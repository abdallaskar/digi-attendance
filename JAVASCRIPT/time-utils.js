/**
 * time-utils.js
 * Standardized Africa/Cairo timezone engine (UTC+2 / UTC+3 automatic DST).
 * Pure ES Module with zero external dependencies.
 */

export const CAIRO_TIMEZONE = 'Africa/Cairo';
export const STALE_SESSION_HOURS = 16;
export const STALE_SESSION_MINUTES = STALE_SESSION_HOURS * 60;

const WEEKDAY_SHORT_NAMES = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];

const cairoPartsFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

const cairoDisplayTimeFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const cairoClockFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
  hourCycle: 'h23',
});

const cairoDisplayDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});

const cairoFullDateFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  weekday: 'long',
  month: 'long',
  day: 'numeric',
  year: 'numeric',
});

const cairoMonthNameFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO_TIMEZONE,
  month: 'long',
  year: 'numeric',
});

function pad2(num) {
  return String(num).padStart(2, '0');
}

function toValidDate(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date value: ${String(input)}`);
  }
  return d;
}

/**
 * Extracts numeric date/time parts in Africa/Cairo timezone.
 * @param {Date|string|number} [input=new Date()]
 */
export function getCairoParts(input = new Date()) {
  const date = toValidDate(input);
  const parts = cairoPartsFormatter.formatToParts(date);
  const map = {};
  for (const part of parts) {
    if (part.type !== 'literal') {
      map[part.type] = Number(part.value);
    }
  }
  const hour = map.hour === 24 ? 0 : map.hour;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute,
    second: map.second,
  };
}

/**
 * Computes exact UTC offset in minutes for Africa/Cairo at the given instant
 * (e.g. +120 for UTC+2 winter, +180 for UTC+3 summer DST).
 * @param {Date|string|number} [input=new Date()]
 * @returns {number}
 */
export function getCairoOffsetMinutes(input = new Date()) {
  const date = toValidDate(input);
  const parts = getCairoParts(date);
  const asUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  const actualUtcSecondsMs = Math.floor(date.getTime() / 1000) * 1000;
  return Math.round((asUtcMs - actualUtcSecondsMs) / 60000);
}

/**
 * Formats exact Cairo offset string, e.g. "+02:00" or "+03:00".
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function getCairoOffsetString(input = new Date()) {
  const totalMinutes = getCairoOffsetMinutes(input);
  const sign = totalMinutes >= 0 ? '+' : '-';
  const abs = Math.abs(totalMinutes);
  const hours = Math.floor(abs / 60);
  const minutes = abs % 60;
  return `${sign}${pad2(hours)}:${pad2(minutes)}`;
}

/**
 * Formats an instant as ISO 8601 with explicit Africa/Cairo offset
 * (e.g. "2026-12-15T09:00:00+02:00").
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function formatCairoISO(input = new Date()) {
  const date = toValidDate(input);
  const p = getCairoParts(date);
  const offset = getCairoOffsetString(date);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}${offset}`;
}

/**
 * Derives YYYY-MM-DD strictly in Africa/Cairo timezone.
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function getCairoDateKey(input = new Date()) {
  const p = getCairoParts(input);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/**
 * Derives YYYY-MM strictly in Africa/Cairo timezone.
 * @param {Date|string|number} [input=new Date()]
 * @returns {string}
 */
export function getCairoMonthKey(input = new Date()) {
  const p = getCairoParts(input);
  return `${p.year}-${pad2(p.month)}`;
}

/**
 * Returns all 7 days (Saturday through Friday) of the current Africa/Cairo week.
 * Attendance is open all 7 days of the week without weekend restrictions.
 * @param {Date|string|number} [reference=new Date()]
 */
export function getCairoWeekDays(reference = new Date()) {
  const todayKey = getCairoDateKey(reference);
  const [year, month, day] = todayKey.split('-').map(Number);
  const refNoonUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  const dayOfWeek = refNoonUtc.getUTCDay(); // 0 (Sun) .. 6 (Sat)
  const daysSinceSaturday = (dayOfWeek + 1) % 7; // 0 for Sat, 1 for Sun, ..., 6 for Fri
  const saturdayMs = refNoonUtc.getTime() - daysSinceSaturday * 86400000;

  const days = [];
  for (let i = 0; i < 7; i += 1) {
    const d = new Date(saturdayMs + i * 86400000);
    const key = `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    days.push({
      dateKey: key,
      dayShort: WEEKDAY_SHORT_NAMES[i],
      dayNumber: d.getUTCDate(),
      isToday: key === todayKey,
    });
  }
  return days;
}

/**
 * Returns { startDate, endDate } (YYYY-MM-DD) for the current 7-day week (Sat-Fri).
 * @param {Date|string|number} [reference=new Date()]
 */
export function getCairoWeekBounds(reference = new Date()) {
  const days = getCairoWeekDays(reference);
  return {
    startDate: days[0].dateKey,
    endDate: days[6].dateKey,
  };
}

/**
 * Formats the readable month name in Africa/Cairo (e.g. "December 2026").
 * @param {Date|string|number} [input=new Date()]
 */
export function formatCairoMonthName(input = new Date()) {
  return cairoMonthNameFormatter.format(toValidDate(input));
}

/**
 * Formats live 24-hour clock string (HH:mm:ss) in Africa/Cairo.
 */
export function formatCairoClock(input = new Date()) {
  const date = toValidDate(input);
  const formatted = cairoClockFormatter.format(date);
  return formatted.startsWith('24:') ? `00:${formatted.slice(3)}` : formatted;
}

/**
 * Formats display time (e.g. "09:00 AM") in Africa/Cairo.
 */
export function formatCairoDisplayTime(isoOrDate) {
  if (!isoOrDate) return '—';
  try {
    return cairoDisplayTimeFormatter.format(toValidDate(isoOrDate));
  } catch {
    return '—';
  }
}

/**
 * Formats a YYYY-MM-DD date key or ISO timestamp as a readable Cairo date (e.g. "Tue, Dec 15, 2026").
 */
export function formatCairoDisplayDate(dateKeyOrIso) {
  if (!dateKeyOrIso) return '—';
  try {
    if (typeof dateKeyOrIso === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateKeyOrIso)) {
      const [y, m, d] = dateKeyOrIso.split('-').map(Number);
      return cairoDisplayDateFormatter.format(new Date(Date.UTC(y, m - 1, d, 12, 0, 0)));
    }
    return cairoDisplayDateFormatter.format(toValidDate(dateKeyOrIso));
  } catch {
    return String(dateKeyOrIso);
  }
}

/**
 * Formats a full headline date in Africa/Cairo (e.g. "Tuesday, December 15, 2026").
 */
export function formatCairoFullDate(input = new Date()) {
  return cairoFullDateFormatter.format(toValidDate(input));
}

/**
 * Formats an ISO timestamp for CSV / Excel cells in Africa/Cairo (e.g. "2026-12-15 09:00:00 (+02:00)").
 */
export function formatCairoDateTimeForCsv(isoString) {
  if (!isoString) return '';
  try {
    const date = toValidDate(isoString);
    const p = getCairoParts(date);
    const offset = getCairoOffsetString(date);
    return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)} (${offset})`;
  } catch {
    return '';
  }
}

/**
 * Extracts { date: 'YYYY-MM-DD', time: 'HH:mm' } in Africa/Cairo for HTML date/time inputs.
 */
export function isoToCairoInputParts(isoString) {
  if (!isoString) return { date: '', time: '' };
  const p = getCairoParts(isoString);
  return {
    date: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
    time: `${pad2(p.hour)}:${pad2(p.minute)}`,
  };
}

/**
 * Converts a Cairo wall-clock date ('YYYY-MM-DD') and time ('HH:mm' or 'HH:mm:ss')
 * into an exact ISO 8601 string with the accurate Africa/Cairo DST offset.
 * Independent of the browser's local timezone.
 * @param {string} dateStr
 * @param {string} timeStr
 * @returns {string}
 */
export function cairoWallClockToISO(dateStr, timeStr) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    throw new Error('Date must be in YYYY-MM-DD format.');
  }
  const timeMatch = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(timeStr || '');
  if (!timeMatch) {
    throw new Error('Time must be in HH:mm format.');
  }

  const [year, month, day] = dateStr.split('-').map(Number);
  const hour = Number(timeMatch[1]);
  const minute = Number(timeMatch[2]);
  const second = Number(timeMatch[3] || 0);

  const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);

  // Two-pass offset convergence to handle winter (+02:00) and summer DST (+03:00)
  const initialGuess = new Date(wallAsUtcMs - 120 * 60000);
  const offset1 = getCairoOffsetMinutes(initialGuess);
  const refinedUtc = new Date(wallAsUtcMs - offset1 * 60000);
  const offset2 = getCairoOffsetMinutes(refinedUtc);
  const finalDate = offset1 === offset2 ? refinedUtc : new Date(wallAsUtcMs - offset2 * 60000);

  return formatCairoISO(finalDate);
}

/**
 * Calculates elapsed minutes between two ISO timestamps accurately across overnight
 * shifts and DST boundaries. Returns 0 if end <= start.
 * @param {string|Date} checkInISO
 * @param {string|Date} checkOutISO
 * @returns {number}
 */
export function calculateDurationMinutes(checkInISO, checkOutISO) {
  if (!checkInISO || !checkOutISO) return 0;
  const startMs = toValidDate(checkInISO).getTime();
  const endMs = toValidDate(checkOutISO).getTime();
  if (endMs <= startMs) return 0;
  return Math.round((endMs - startMs) / 60000);
}

/**
 * Returns true if an open session has elapsed >= 16 hours (960 minutes).
 * @param {string|Date} checkInISO
 * @param {Date|string|number} [now=new Date()]
 * @returns {boolean}
 */
export function isSessionStale(checkInISO, now = new Date()) {
  if (!checkInISO) return false;
  const elapsedMinutes = calculateDurationMinutes(checkInISO, now);
  return elapsedMinutes >= STALE_SESSION_MINUTES;
}

/**
 * Formats duration in minutes as human-readable "Xh YYm" (e.g. "7h 30m").
 * @param {number} totalMinutes
 * @returns {string}
 */
export function formatDuration(totalMinutes) {
  const safe = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  return `${hours}h ${pad2(minutes)}m`;
}

/**
 * Formats duration in minutes as "HH:MM" for compact CSV reporting.
 * @param {number} totalMinutes
 * @returns {string}
 */
export function formatDurationHHMM(totalMinutes) {
  const safe = Math.max(0, Math.round(Number(totalMinutes) || 0));
  const hours = Math.floor(safe / 60);
  const minutes = safe % 60;
  return `${pad2(hours)}:${pad2(minutes)}`;
}

/**
 * Validates a retroactive (past) Online check-in (and optional past check-out)
 * strictly in Africa/Cairo timezone. Disallows future timestamps.
 */
export function validatePastOnlineSession({
  checkInDate,
  checkInTime,
  checkOutDate = '',
  checkOutTime = '',
  includeCheckOut = true,
  now = new Date(),
}) {
  if (!checkInDate || !checkInTime) {
    return { valid: false, error: 'Please select both a past Check-In date and time (Africa/Cairo).' };
  }

  let checkInISO;
  try {
    checkInISO = cairoWallClockToISO(checkInDate, checkInTime);
  } catch (err) {
    return { valid: false, error: err.message };
  }

  const nowMs = toValidDate(now).getTime();
  const inMs = Date.parse(checkInISO);

  if (inMs > nowMs) {
    return { valid: false, error: 'Past Check-In time cannot be in the future (Africa/Cairo).' };
  }

  if (!includeCheckOut) {
    if (isSessionStale(checkInISO, now)) {
      return {
        valid: false,
        error: `Cannot open an ongoing session starting more than ${STALE_SESSION_HOURS} hours ago. Check "Also set past Check-Out time" to log a completed past session instead.`,
      };
    }
    return {
      valid: true,
      checkInISO,
      checkOutISO: null,
      dateKey: getCairoDateKey(checkInISO),
      durationMinutes: 0,
    };
  }

  if (!checkOutDate || !checkOutTime) {
    return { valid: false, error: 'Please select both a past Check-Out date and time (Africa/Cairo).' };
  }

  let checkOutISO;
  try {
    checkOutISO = cairoWallClockToISO(checkOutDate, checkOutTime);
  } catch (err) {
    return { valid: false, error: err.message };
  }

  const outMs = Date.parse(checkOutISO);
  if (outMs > nowMs) {
    return { valid: false, error: 'Past Check-Out time cannot be in the future (Africa/Cairo).' };
  }
  if (outMs <= inMs) {
    return { valid: false, error: 'Check-Out time must be strictly after Check-In time.' };
  }

  const durationMinutes = calculateDurationMinutes(checkInISO, checkOutISO);
  if (durationMinutes <= 0) {
    return { valid: false, error: 'Session duration must be at least 1 minute.' };
  }

  return {
    valid: true,
    checkInISO,
    checkOutISO,
    dateKey: getCairoDateKey(checkInISO),
    durationMinutes,
  };
}

/**
 * Validates checking out an already-open Online session at a past Africa/Cairo timestamp.
 */
export function validatePastOnlineCheckOut({ checkInISO, checkOutDate, checkOutTime, now = new Date() }) {
  if (!checkOutDate || !checkOutTime) {
    return { valid: false, error: 'Please select both a past Check-Out date and time (Africa/Cairo).' };
  }

  let checkOutISO;
  try {
    checkOutISO = cairoWallClockToISO(checkOutDate, checkOutTime);
  } catch (err) {
    return { valid: false, error: err.message };
  }

  const nowMs = toValidDate(now).getTime();
  const inMs = Date.parse(checkInISO);
  const outMs = Date.parse(checkOutISO);

  if (outMs > nowMs) {
    return { valid: false, error: 'Check-Out time cannot be in the future (Africa/Cairo).' };
  }
  if (outMs <= inMs) {
    return { valid: false, error: 'Check-Out time must be strictly after your Check-In time.' };
  }

  const durationMinutes = calculateDurationMinutes(checkInISO, checkOutISO);
  return {
    valid: true,
    checkOutISO,
    durationMinutes,
  };
}
