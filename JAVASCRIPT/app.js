/**
 * app.js
 * Main application controller for HTML/dashboard.html (Member) and HTML/manager.html (Manager & Admin).
 * Handles live Africa/Cairo clocks, real-time Firestore listeners, attendance Check-In/Check-Out,
 * 16-hour stale open session enforcement, audited record editing, CSV reporting, and Admin user management.
 */

import {
  addDoc,
  collection,
  createUserWithEmailAndPassword,
  db,
  doc,
  getDocs,
  getSecondaryAuth,
  onSnapshot,
  orderBy,
  query,
  sendPasswordResetEmail,
  serverTimestamp,
  setDoc,
  signOut,
  updateDoc,
  where,
} from './firebase-config.js';

import {
  formatRoleLabel,
  initChangePasswordModal,
  mapAuthError,
  requireAuth,
} from './auth.js';

import {
  CAIRO_TIMEZONE,
  STALE_SESSION_HOURS,
  cairoWallClockToISO,
  calculateDurationMinutes,
  formatCairoClock,
  formatCairoDisplayDate,
  formatCairoDisplayTime,
  formatCairoFullDate,
  formatCairoISO,
  formatDuration,
  getCairoDateKey,
  getCairoMonthKey,
  getCairoOffsetString,
  isSessionStale,
  isoToCairoInputParts,
  validatePastOnlineCheckOut,
  validatePastOnlineSession,
} from './time-utils.js';

import {
  buildMemberSummaryCsv,
  buildSessionLogsCsv,
  computeAttendanceSummary,
  computeMemberSummaries,
  downloadCsvFile,
  filterAttendanceLogs,
  getWorkModeLabel,
  normalizeWorkMode,
} from './reporting-utils.js';

/* ==========================================================================
   Shared UI & Safety Helpers
   ========================================================================== */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, isError = false) {
  const region = document.getElementById('toastRegion');
  if (!region) return;
  const el = document.createElement('div');
  el.className = `toast${isError ? ' toast-error' : ''}`;
  el.setAttribute('role', isError ? 'alert' : 'status');
  el.textContent = message;
  region.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

/**
 * Captures the user's current GPS coordinates at the moment of check-in/check-out.
 * Resolves gracefully with status ('captured' | 'denied' | 'timeout' | 'unavailable')
 * so attendance logging never silently crashes if GPS is unavailable.
 */
function captureUserLocation() {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      resolve({ status: 'unavailable', location: null });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const accuracyMeters = Number.isFinite(pos.coords.accuracy)
          ? Math.round(pos.coords.accuracy)
          : null;
        resolve({
          status: 'captured',
          location: {
            lat,
            lng,
            accuracyMeters,
            capturedAt: formatCairoISO(new Date()),
            mapUrl: `https://www.google.com/maps?q=${lat},${lng}`,
          },
        });
      },
      (err) => {
        if (err?.code === 1) {
          resolve({ status: 'denied', location: null });
        } else if (err?.code === 3) {
          resolve({ status: 'timeout', location: null });
        } else {
          resolve({ status: 'unavailable', location: null });
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 30000,
      }
    );
  });
}

function renderLocationCellHtml(loc, status) {
  if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') {
    const coords = `${loc.lat.toFixed(4)}, ${loc.lng.toFixed(4)}`;
    const acc = typeof loc.accuracyMeters === 'number' ? ` · ±${loc.accuracyMeters}m` : '';
    const mapUrl = `https://www.google.com/maps?q=${encodeURIComponent(`${loc.lat},${loc.lng}`)}`;
    return `
      <a href="${mapUrl}" target="_blank" rel="noopener noreferrer">View Map</a>
      <span class="cell-secondary tabular-nums">${escapeHtml(coords + acc)}</span>
    `;
  }
  if (status === 'denied') return '<span class="text-muted">Permission denied</span>';
  if (status === 'timeout') return '<span class="text-muted">GPS timeout</span>';
  if (status === 'unavailable') return '<span class="text-muted">Unavailable</span>';
  return '<span class="text-muted">—</span>';
}

function renderStatusBadge(status, isStale = false) {
  if (status === 'open' && isStale) {
    return '<span class="badge badge-stale"><span class="badge-dot"></span>Stale (&gt;16h)</span>';
  }
  if (status === 'open') {
    return '<span class="badge badge-open"><span class="badge-dot"></span>Open</span>';
  }
  if (status === 'adjusted') {
    return '<span class="badge badge-adjusted">Adjusted</span>';
  }
  return '<span class="badge badge-completed">Completed</span>';
}

function initTopbarClockAndNetwork() {
  const networkPill = document.getElementById('networkStatusPill');
  const networkText = document.getElementById('networkStatusText');

  function updateNetwork() {
    if (!networkPill || !networkText) return;
    const online = navigator.onLine;
    networkPill.classList.toggle('is-offline', !online);
    networkText.textContent = online ? 'Online' : 'Offline (Local Cache)';
  }

  updateNetwork();
  window.addEventListener('online', () => {
    updateNetwork();
    showToast('Connection restored. Syncing attendance records...');
  });
  window.addEventListener('offline', () => {
    updateNetwork();
    showToast('Offline mode active. Firestore offline cache is enabled.', true);
  });
}

function setTopbarUser(profile) {
  const nameEl = document.getElementById('topbarUserName');
  const roleEl = document.getElementById('topbarUserRole');
  if (nameEl) nameEl.textContent = profile.name || profile.email;
  if (roleEl) roleEl.textContent = formatRoleLabel(profile.role);
}

/* ==========================================================================
   Shared Personal Attendance Component (dashboard.html & manager.html Tab 3)
   ========================================================================== */
function mountPersonalAttendance(rootEl, currentUser, { readOnlyPreview = false } = {}) {
  if (!rootEl) return;

  const currentMonth = getCairoMonthKey();
  const todayKey = getCairoDateKey();

  rootEl.innerHTML = `
    <div id="paStaleAlert" class="alert alert-error" role="alert" hidden></div>

    <div class="kpi-grid kpi-grid-6" aria-label="Monthly Attendance Summary">
      <div class="card card-compact kpi-card">
        <span class="text-label">Offline Days</span>
        <span id="paKpiOfflineDays" class="kpi-value">0 days</span>
        <span id="paKpiOfflineDaysSub" class="kpi-sub">Current month · Offline</span>
      </div>
      <div class="card card-compact kpi-card">
        <span class="text-label">Offline Hours</span>
        <span id="paKpiOfflineHours" class="kpi-value">0h 00m</span>
        <span id="paKpiOfflineHoursSub" class="kpi-sub">Current month · Offline</span>
      </div>
      <div class="card card-compact kpi-card">
        <span class="text-label">Online Days</span>
        <span id="paKpiOnlineDays" class="kpi-value">0 days</span>
        <span id="paKpiOnlineDaysSub" class="kpi-sub">Current month · Online</span>
      </div>
      <div class="card card-compact kpi-card">
        <span class="text-label">Online Hours</span>
        <span id="paKpiOnlineHours" class="kpi-value">0h 00m</span>
        <span id="paKpiOnlineHoursSub" class="kpi-sub">Current month · Online</span>
      </div>
      <div class="card card-compact kpi-card kpi-card-total">
        <span class="text-label">Total Days</span>
        <span id="paKpiTotalDays" class="kpi-value">0 days</span>
        <span id="paKpiTotalDaysSub" class="kpi-sub">Offline + Online</span>
      </div>
      <div class="card card-compact kpi-card kpi-card-total">
        <span class="text-label">Total Hours</span>
        <span id="paKpiTotalHours" class="kpi-value">0h 00m</span>
        <span id="paKpiTotalHoursSub" class="kpi-sub">Offline + Online</span>
      </div>
    </div>

    <section class="card attendance-hero">
      <div class="clock-panel">
        <div>
          <div class="clock-meta-row">
            <span class="text-label">Cairo Time &middot; Africa/Cairo</span>
            <span id="paStatusBadge" class="badge badge-completed">Checked Out</span>
          </div>
          <div id="paHeroClock" class="text-display clock-readout">--:--:--</div>
          <div id="paHeroDate" class="clock-date-line">—</div>
          <div id="paHeroOffset" class="text-muted" style="margin-top: 2px;">UTC+02:00</div>
        </div>
        <div class="clock-policy-note">
          Open <strong>7 days a week</strong> (Saturday–Friday) for On-site (Offline) and Online sessions. Overnight shifts are credited to the check-in date.
        </div>
      </div>

      <div class="session-panel">
        <div id="paCheckInControls" class="auth-form" style="gap: 16px;">
          <div class="form-group">
            <span class="form-label">Select Work Mode</span>
            <div class="work-mode-group" role="radiogroup" aria-label="Work Mode">
              <label class="work-mode-option">
                <input type="radio" name="paWorkMode" value="On-site" checked />
                <span class="work-mode-label">
                  <strong>On-site (Offline)</strong>
                  <span>In-person / campus</span>
                </span>
              </label>
              <label class="work-mode-option">
                <input type="radio" name="paWorkMode" value="Online" />
                <span class="work-mode-label">
                  <strong>Online</strong>
                  <span>Remote session</span>
                </span>
              </label>
            </div>
          </div>

          <div id="paOnlineTimingWrap" class="timing-panel" hidden>
            <div class="timing-header">
              <span class="form-label">Online Session Timing</span>
              <div class="chart-toggle" role="group" aria-label="Online check-in timing">
                <button type="button" class="chart-toggle-btn is-active" data-pa-in-timing="now">Check In Now</button>
                <button type="button" class="chart-toggle-btn" data-pa-in-timing="past">Past Date &amp; Time</button>
              </div>
            </div>

            <div id="paPastOnlinePanel" class="timing-body" hidden>
              <div id="paPastOnlineError" class="alert alert-error" role="alert" hidden></div>

              <div class="timing-grid">
                <div class="form-group">
                  <label for="paPastCheckInDate" class="form-label">Check-In Date (Cairo)</label>
                  <input id="paPastCheckInDate" type="date" class="form-control" />
                </div>
                <div class="form-group">
                  <label for="paPastCheckInTime" class="form-label">Check-In Time (Cairo)</label>
                  <input id="paPastCheckInTime" type="time" class="form-control" />
                </div>
              </div>

              <label class="checkbox-row">
                <input id="paPastIncludeCheckOut" type="checkbox" checked />
                <span>Also set past Check-Out time (save completed session)</span>
              </label>

              <div id="paPastCheckOutFields" class="timing-body">
                <div class="timing-grid">
                  <div class="form-group">
                    <label for="paPastCheckOutDate" class="form-label">Check-Out Date (Cairo)</label>
                    <input id="paPastCheckOutDate" type="date" class="form-control" />
                  </div>
                  <div class="form-group">
                    <label for="paPastCheckOutTime" class="form-label">Check-Out Time (Cairo)</label>
                    <input id="paPastCheckOutTime" type="time" class="form-control" />
                  </div>
                </div>
                <div class="alert alert-neutral">
                  <span>Calculated Duration:</span>
                  <strong id="paPastDurationPreview" class="tabular-nums">—</strong>
                </div>
              </div>
            </div>
          </div>

          <div class="form-group">
            <label for="paSessionNotes" class="form-label">Session Notes (Optional)</label>
            <input
              id="paSessionNotes"
              type="text"
              class="form-control"
              maxlength="240"
              placeholder="Optional task summary or location note..."
            />
          </div>
        </div>

        <div id="paActiveSessionBox" hidden>
          <div class="active-session-box">
            <div class="active-session-item">
              <span class="text-label">Checked In (Cairo)</span>
              <span id="paActiveCheckIn" class="active-session-value">—</span>
            </div>
            <div class="active-session-item">
              <span class="text-label">Elapsed Duration</span>
              <span id="paActiveElapsed" class="active-session-value">0h 00m</span>
            </div>
            <div class="active-session-item">
              <span class="text-label">Work Mode</span>
              <span id="paActiveMode" class="active-session-value">—</span>
            </div>
          </div>
          <p id="paActiveNotes" class="text-muted" style="margin-top: 10px;"></p>

          <div id="paOnlineOutTimingWrap" class="timing-panel" style="margin-top: 14px;" hidden>
            <div class="timing-header">
              <span class="form-label">Online Check-Out Timing</span>
              <div class="chart-toggle" role="group" aria-label="Online check-out timing">
                <button type="button" class="chart-toggle-btn is-active" data-pa-out-timing="now">Check Out Now</button>
                <button type="button" class="chart-toggle-btn" data-pa-out-timing="past">Past Date &amp; Time</button>
              </div>
            </div>

            <div id="paActivePastOutPanel" class="timing-body" hidden>
              <div id="paActivePastOutError" class="alert alert-error" role="alert" hidden></div>
              <div class="timing-grid">
                <div class="form-group">
                  <label for="paActivePastOutDate" class="form-label">Check-Out Date (Cairo)</label>
                  <input id="paActivePastOutDate" type="date" class="form-control" />
                </div>
                <div class="form-group">
                  <label for="paActivePastOutTime" class="form-label">Check-Out Time (Cairo)</label>
                  <input id="paActivePastOutTime" type="time" class="form-control" />
                </div>
              </div>
              <div class="alert alert-neutral">
                <span>Session Duration:</span>
                <strong id="paActivePastDurationPreview" class="tabular-nums">—</strong>
              </div>
            </div>
          </div>
        </div>

        <button type="button" id="paActionBtn" class="btn btn-primary btn-block">
          Check In
        </button>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div class="card-title-group">
          <span class="text-label">Personal Log</span>
          <h2 class="text-h2">Attendance History</h2>
        </div>
      </div>

      <div class="toolbar">
        <div class="filters-grid">
          <div class="form-group filter-field">
            <label for="paFilterPeriodMode" class="form-label">Filter By</label>
            <select id="paFilterPeriodMode" class="form-select">
              <option value="month">Month</option>
              <option value="range">Custom Date Range</option>
              <option value="all">All Time</option>
            </select>
          </div>

          <div id="paFilterMonthWrap" class="form-group filter-field">
            <label for="paFilterMonth" class="form-label">Month</label>
            <input id="paFilterMonth" type="month" class="form-control" value="${escapeHtml(currentMonth)}" />
          </div>

          <div id="paFilterStartWrap" class="form-group filter-field" hidden>
            <label for="paFilterStart" class="form-label">Start Date</label>
            <input id="paFilterStart" type="date" class="form-control" value="${escapeHtml(todayKey)}" />
          </div>

          <div id="paFilterEndWrap" class="form-group filter-field" hidden>
            <label for="paFilterEnd" class="form-label">End Date</label>
            <input id="paFilterEnd" type="date" class="form-control" value="${escapeHtml(todayKey)}" />
          </div>

          <div class="form-group filter-field">
            <label for="paFilterWorkMode" class="form-label">Work Mode</label>
            <select id="paFilterWorkMode" class="form-select">
              <option value="">All Modes</option>
              <option value="On-site">On-site (Offline)</option>
              <option value="Online">Online</option>
            </select>
          </div>
        </div>

        <div class="toolbar-actions">
          <button type="button" id="paFilterResetBtn" class="btn btn-secondary btn-sm">Reset</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date (Cairo)</th>
              <th>Check-In</th>
              <th>Check-Out</th>
              <th>Duration</th>
              <th>Work Mode</th>
              <th>Status</th>
              <th>Location</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody id="paHistoryBody"></tbody>
        </table>
      </div>
    </section>
  `;

  // DOM References
  const staleAlert = rootEl.querySelector('#paStaleAlert');
  const statusBadge = rootEl.querySelector('#paStatusBadge');
  const heroClock = rootEl.querySelector('#paHeroClock');
  const heroDate = rootEl.querySelector('#paHeroDate');
  const heroOffset = rootEl.querySelector('#paHeroOffset');
  const checkInControls = rootEl.querySelector('#paCheckInControls');
  const onlineTimingWrap = rootEl.querySelector('#paOnlineTimingWrap');
  const pastOnlinePanel = rootEl.querySelector('#paPastOnlinePanel');
  const pastOnlineError = rootEl.querySelector('#paPastOnlineError');
  const pastCheckInDate = rootEl.querySelector('#paPastCheckInDate');
  const pastCheckInTime = rootEl.querySelector('#paPastCheckInTime');
  const pastIncludeCheckOut = rootEl.querySelector('#paPastIncludeCheckOut');
  const pastCheckOutFields = rootEl.querySelector('#paPastCheckOutFields');
  const pastCheckOutDate = rootEl.querySelector('#paPastCheckOutDate');
  const pastCheckOutTime = rootEl.querySelector('#paPastCheckOutTime');
  const pastDurationPreview = rootEl.querySelector('#paPastDurationPreview');
  const sessionNotesInput = rootEl.querySelector('#paSessionNotes');
  const activeSessionBox = rootEl.querySelector('#paActiveSessionBox');
  const activeCheckInEl = rootEl.querySelector('#paActiveCheckIn');
  const activeElapsedEl = rootEl.querySelector('#paActiveElapsed');
  const activeModeEl = rootEl.querySelector('#paActiveMode');
  const activeNotesEl = rootEl.querySelector('#paActiveNotes');
  const onlineOutTimingWrap = rootEl.querySelector('#paOnlineOutTimingWrap');
  const activePastOutPanel = rootEl.querySelector('#paActivePastOutPanel');
  const activePastOutError = rootEl.querySelector('#paActivePastOutError');
  const activePastOutDate = rootEl.querySelector('#paActivePastOutDate');
  const activePastOutTime = rootEl.querySelector('#paActivePastOutTime');
  const activePastDurationPreview = rootEl.querySelector('#paActivePastDurationPreview');
  const actionBtn = rootEl.querySelector('#paActionBtn');

  const kpiOfflineDays = rootEl.querySelector('#paKpiOfflineDays');
  const kpiOfflineDaysSub = rootEl.querySelector('#paKpiOfflineDaysSub');
  const kpiOfflineHours = rootEl.querySelector('#paKpiOfflineHours');
  const kpiOfflineHoursSub = rootEl.querySelector('#paKpiOfflineHoursSub');
  const kpiOnlineDays = rootEl.querySelector('#paKpiOnlineDays');
  const kpiOnlineDaysSub = rootEl.querySelector('#paKpiOnlineDaysSub');
  const kpiOnlineHours = rootEl.querySelector('#paKpiOnlineHours');
  const kpiOnlineHoursSub = rootEl.querySelector('#paKpiOnlineHoursSub');
  const kpiTotalDays = rootEl.querySelector('#paKpiTotalDays');
  const kpiTotalDaysSub = rootEl.querySelector('#paKpiTotalDaysSub');
  const kpiTotalHours = rootEl.querySelector('#paKpiTotalHours');
  const kpiTotalHoursSub = rootEl.querySelector('#paKpiTotalHoursSub');

  const periodModeSel = rootEl.querySelector('#paFilterPeriodMode');
  const monthWrap = rootEl.querySelector('#paFilterMonthWrap');
  const startWrap = rootEl.querySelector('#paFilterStartWrap');
  const endWrap = rootEl.querySelector('#paFilterEndWrap');
  const monthInput = rootEl.querySelector('#paFilterMonth');
  const startInput = rootEl.querySelector('#paFilterStart');
  const endInput = rootEl.querySelector('#paFilterEnd');
  const modeFilterSel = rootEl.querySelector('#paFilterWorkMode');
  const resetBtn = rootEl.querySelector('#paFilterResetBtn');
  const historyBody = rootEl.querySelector('#paHistoryBody');

  let personalLogs = [];
  let activeOpenSession = null;
  let openSessionsCount = 0;
  let logsLoaded = readOnlyPreview;
  let isSubmitting = false;
  let onlineInTiming = 'now'; // 'now' | 'past'
  let onlineOutTiming = 'now'; // 'now' | 'past'

  function seedPastInputsDefaults() {
    const now = new Date();
    const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
    const inParts = isoToCairoInputParts(formatCairoISO(oneHourAgo));
    const outParts = isoToCairoInputParts(formatCairoISO(now));
    if (pastCheckInDate) pastCheckInDate.value = inParts.date;
    if (pastCheckInTime) pastCheckInTime.value = inParts.time;
    if (pastCheckOutDate) pastCheckOutDate.value = outParts.date;
    if (pastCheckOutTime) pastCheckOutTime.value = outParts.time;
    if (activePastOutDate) activePastOutDate.value = outParts.date;
    if (activePastOutTime) activePastOutTime.value = outParts.time;
    const maxDate = outParts.date;
    [pastCheckInDate, pastCheckOutDate, activePastOutDate].forEach((el) => {
      if (el) el.max = maxDate;
    });
  }

  function updatePastPreviews() {
    if (pastDurationPreview && pastOnlinePanel && !pastOnlinePanel.hidden && pastIncludeCheckOut?.checked) {
      const res = validatePastOnlineSession({
        checkInDate: pastCheckInDate.value,
        checkInTime: pastCheckInTime.value,
        checkOutDate: pastCheckOutDate.value,
        checkOutTime: pastCheckOutTime.value,
        includeCheckOut: true,
        now: new Date(),
      });
      pastDurationPreview.textContent = res.valid
        ? `${formatDuration(res.durationMinutes)} (${res.durationMinutes} min)`
        : res.error;
    }

    if (activePastDurationPreview && activeOpenSession && activePastOutPanel && !activePastOutPanel.hidden) {
      const res = validatePastOnlineCheckOut({
        checkInISO: activeOpenSession.checkIn,
        checkOutDate: activePastOutDate.value,
        checkOutTime: activePastOutTime.value,
        now: new Date(),
      });
      activePastDurationPreview.textContent = res.valid
        ? `${formatDuration(res.durationMinutes)} (${res.durationMinutes} min)`
        : res.error;
    }
  }

  function syncOnlineTimingUI() {
    const selectedMode = rootEl.querySelector('input[name="paWorkMode"]:checked')?.value || 'On-site';
    const isOnline = selectedMode === 'Online';
    if (onlineTimingWrap) onlineTimingWrap.hidden = !isOnline;
    if (!isOnline) {
      onlineInTiming = 'now';
      rootEl.querySelectorAll('[data-pa-in-timing]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.paInTiming === 'now');
      });
    }
    if (pastOnlinePanel) pastOnlinePanel.hidden = !(isOnline && onlineInTiming === 'past');
    if (pastCheckOutFields && pastIncludeCheckOut) {
      pastCheckOutFields.hidden = !pastIncludeCheckOut.checked;
    }
    if (pastOnlineError) pastOnlineError.hidden = true;
    updatePastPreviews();
  }

  seedPastInputsDefaults();

  rootEl.querySelectorAll('input[name="paWorkMode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncOnlineTimingUI();
      renderHeroState();
    });
  });

  rootEl.querySelectorAll('[data-pa-in-timing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onlineInTiming = btn.dataset.paInTiming;
      rootEl.querySelectorAll('[data-pa-in-timing]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.paInTiming === onlineInTiming);
      });
      if (onlineInTiming === 'past') seedPastInputsDefaults();
      syncOnlineTimingUI();
      renderHeroState();
    });
  });

  pastIncludeCheckOut?.addEventListener('change', () => {
    syncOnlineTimingUI();
    renderHeroState();
  });

  [pastCheckInDate, pastCheckInTime, pastCheckOutDate, pastCheckOutTime, activePastOutDate, activePastOutTime].forEach(
    (el) => {
      el?.addEventListener('change', () => {
        if (pastOnlineError) pastOnlineError.hidden = true;
        if (activePastOutError) activePastOutError.hidden = true;
        updatePastPreviews();
      });
    }
  );

  rootEl.querySelectorAll('[data-pa-out-timing]').forEach((btn) => {
    btn.addEventListener('click', () => {
      onlineOutTiming = btn.dataset.paOutTiming;
      rootEl.querySelectorAll('[data-pa-out-timing]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.paOutTiming === onlineOutTiming);
      });
      if (onlineOutTiming === 'past') {
        const nowParts = isoToCairoInputParts(formatCairoISO(new Date()));
        if (activePastOutDate) {
          activePastOutDate.value = nowParts.date;
          activePastOutDate.max = nowParts.date;
        }
        if (activePastOutTime) activePastOutTime.value = nowParts.time;
      }
      if (activePastOutPanel) activePastOutPanel.hidden = onlineOutTiming !== 'past';
      if (activePastOutError) activePastOutError.hidden = true;
      updatePastPreviews();
      renderHeroState();
    });
  });

  function syncFilterVisibility() {
    const mode = periodModeSel.value;
    monthWrap.hidden = mode !== 'month';
    startWrap.hidden = mode !== 'range';
    endWrap.hidden = mode !== 'range';
  }

  function renderHeroState() {
    const now = new Date();
    heroClock.textContent = formatCairoClock(now);
    heroDate.textContent = formatCairoFullDate(now);
    heroOffset.textContent = `Standardized Cairo Offset: UTC${getCairoOffsetString(now)}`;

    if (!logsLoaded && !readOnlyPreview) {
      checkInControls.hidden = true;
      activeSessionBox.hidden = true;
      staleAlert.hidden = true;
      statusBadge.className = 'badge badge-completed';
      statusBadge.textContent = 'Checking Status...';
      actionBtn.textContent = 'Checking active session...';
      actionBtn.disabled = true;
      return;
    }

    if (activeOpenSession) {
      const elapsedMins = calculateDurationMinutes(activeOpenSession.checkIn, now);
      const stale = isSessionStale(activeOpenSession.checkIn, now);

      checkInControls.hidden = true;
      activeSessionBox.hidden = false;

      activeCheckInEl.textContent = `${formatCairoDisplayDate(activeOpenSession.date)} · ${formatCairoDisplayTime(activeOpenSession.checkIn)}`;
      activeElapsedEl.textContent = formatDuration(elapsedMins);
      activeModeEl.textContent = getWorkModeLabel(activeOpenSession.workMode);
      activeNotesEl.textContent = activeOpenSession.notes
        ? `Note: ${activeOpenSession.notes}`
        : 'No note attached to this session.';

      if (stale) {
        statusBadge.className = 'badge badge-stale';
        statusBadge.innerHTML = '<span class="badge-dot"></span>Stale Open (&gt;16h)';
        if (onlineOutTimingWrap) onlineOutTimingWrap.hidden = true;
        staleAlert.hidden = false;
        staleAlert.innerHTML = `
          <div>
            <strong>Unclosed previous session detected (${escapeHtml(formatDuration(elapsedMins))} elapsed):</strong>
            Your session from <strong>${escapeHtml(formatCairoDisplayDate(activeOpenSession.date))} at ${escapeHtml(formatCairoDisplayTime(activeOpenSession.checkIn))}</strong>
            exceeded the ${STALE_SESSION_HOURS}-hour self check-out limit. Self check-out and new check-ins are locked until Dr. Rania or an Admin closes/adjusts this record.
          </div>
        `;
        actionBtn.textContent = 'Session Locked (>16h) — Contact Academic Director';
        actionBtn.disabled = true;
      } else {
        const isOnlineOpen = normalizeWorkMode(activeOpenSession.workMode) === 'Online';
        if (onlineOutTimingWrap) onlineOutTimingWrap.hidden = !isOnlineOpen;
        if (!isOnlineOpen && activePastOutPanel) {
          onlineOutTiming = 'now';
          activePastOutPanel.hidden = true;
          rootEl.querySelectorAll('[data-pa-out-timing]').forEach((b) => {
            b.classList.toggle('is-active', b.dataset.paOutTiming === 'now');
          });
        }

        statusBadge.className = 'badge badge-active';
        statusBadge.innerHTML = '<span class="badge-dot"></span>Checked In';
        if (openSessionsCount > 1) {
          staleAlert.hidden = false;
          staleAlert.innerHTML = `
            <div>
              <strong>${openSessionsCount} unclosed sessions found:</strong>
              Close your active session below (and any remaining open sessions) before starting a new Check-In.
            </div>
          `;
        } else {
          staleAlert.hidden = true;
        }
        if (isSubmitting) {
          actionBtn.textContent = 'Saving Check-Out...';
        } else if (isOnlineOpen && onlineOutTiming === 'past') {
          actionBtn.textContent = 'Check Out (Past Time)';
        } else {
          actionBtn.textContent = 'Check Out';
        }
        actionBtn.disabled = isSubmitting || readOnlyPreview;
      }
    } else {
      const selectedMode = rootEl.querySelector('input[name="paWorkMode"]:checked')?.value || 'On-site';
      const isOnlinePast = selectedMode === 'Online' && onlineInTiming === 'past';
      checkInControls.hidden = false;
      activeSessionBox.hidden = true;
      staleAlert.hidden = true;
      statusBadge.className = 'badge badge-completed';
      statusBadge.textContent = 'Checked Out';
      if (isSubmitting) {
        actionBtn.textContent = isOnlinePast ? 'Saving Online Session...' : 'Saving Check-In...';
      } else if (isOnlinePast && pastIncludeCheckOut?.checked) {
        actionBtn.textContent = 'Save Past Online Session';
      } else if (isOnlinePast) {
        actionBtn.textContent = 'Check In (Past Time)';
      } else {
        actionBtn.textContent = 'Check In';
      }
      actionBtn.disabled = isSubmitting || readOnlyPreview;
    }
  }

  function renderPersonalMetricsAndTable() {
    const now = new Date();
    const allSummary = computeAttendanceSummary(personalLogs, now);

    const filtered = filterAttendanceLogs(personalLogs, {
      periodMode: periodModeSel.value,
      month: monthInput.value,
      startDate: startInput.value,
      endDate: endInput.value,
      workMode: modeFilterSel.value,
    });

    const monthLabel = allSummary.monthName;
    const offlineDaysCount = allSummary.monthOfflineDays;
    const onlineDaysCount = allSummary.monthOnlineDays;
    const totalDaysCount = allSummary.monthTotalDays;

    kpiOfflineDays.textContent = `${offlineDaysCount} ${offlineDaysCount === 1 ? 'day' : 'days'}`;
    kpiOfflineDaysSub.textContent = `${monthLabel} · Offline`;
    kpiOfflineHours.textContent = formatDuration(allSummary.monthOfflineMinutes);
    kpiOfflineHoursSub.textContent = `${monthLabel} · Offline`;

    kpiOnlineDays.textContent = `${onlineDaysCount} ${onlineDaysCount === 1 ? 'day' : 'days'}`;
    kpiOnlineDaysSub.textContent = `${monthLabel} · Online`;
    kpiOnlineHours.textContent = formatDuration(allSummary.monthOnlineMinutes);
    kpiOnlineHoursSub.textContent = `${monthLabel} · Online`;

    kpiTotalDays.textContent = `${totalDaysCount} ${totalDaysCount === 1 ? 'day' : 'days'}`;
    kpiTotalDaysSub.textContent = `${monthLabel} · Offline + Online`;
    kpiTotalHours.textContent = formatDuration(allSummary.monthTotalMinutes);
    kpiTotalHoursSub.textContent = `${monthLabel} · Offline + Online`;

    if (filtered.length === 0) {
      historyBody.innerHTML = `
        <tr>
          <td colspan="8" class="empty-state">
            No attendance records match the selected filters.
          </td>
        </tr>
      `;
      return;
    }

    historyBody.innerHTML = filtered
      .map((log) => {
        const isOpen = log.status === 'open';
        const stale = isOpen && isSessionStale(log.checkIn, now);
        const durationText = isOpen ? 'In progress' : formatDuration(log.durationMinutes);
        const auditNote = log.editReason
          ? `<span class="cell-secondary">Adjusted by ${escapeHtml(log.editedBy || 'Academic Director')}: ${escapeHtml(log.editReason)}</span>`
          : '';
        return `
          <tr>
            <td class="tabular-nums">
              <span class="cell-primary">${escapeHtml(formatCairoDisplayDate(log.date))}</span>
              <span class="cell-secondary">${escapeHtml(log.date)}</span>
            </td>
            <td class="tabular-nums">${escapeHtml(formatCairoDisplayTime(log.checkIn))}</td>
            <td class="tabular-nums">${log.checkOut ? escapeHtml(formatCairoDisplayTime(log.checkOut)) : '—'}</td>
            <td class="tabular-nums cell-primary">${escapeHtml(durationText)}</td>
            <td>${escapeHtml(getWorkModeLabel(log.workMode))}</td>
            <td>${renderStatusBadge(log.status, stale)}</td>
            <td>${renderLocationCellHtml(log.checkInLocation, log.checkInLocationStatus)}</td>
            <td class="cell-notes">
              ${log.notes ? escapeHtml(log.notes) : '<span class="text-muted">—</span>'}
              ${auditNote}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  // Filter events
  [periodModeSel, monthInput, startInput, endInput, modeFilterSel].forEach((el) => {
    el.addEventListener('change', () => {
      syncFilterVisibility();
      renderPersonalMetricsAndTable();
    });
  });

  resetBtn.addEventListener('click', () => {
    periodModeSel.value = 'month';
    monthInput.value = getCairoMonthKey();
    startInput.value = getCairoDateKey();
    endInput.value = getCairoDateKey();
    modeFilterSel.value = '';
    syncFilterVisibility();
    renderPersonalMetricsAndTable();
  });

  // Check-In / Check-Out handler
  actionBtn.addEventListener('click', async () => {
    if (readOnlyPreview) {
      showToast('Configure Firebase credentials in .env and run `node scripts/generate-env.mjs` to record live attendance.', true);
      return;
    }
    if (isSubmitting || (!logsLoaded && !readOnlyPreview)) return;

    const now = new Date();

    if (activeOpenSession) {
      if (isSessionStale(activeOpenSession.checkIn, now)) {
        showToast('This open session exceeds 16 hours. Please ask Dr. Rania or an Admin to adjust it.', true);
        return;
      }

      const isOnlineOpen = normalizeWorkMode(activeOpenSession.workMode) === 'Online';
      let checkOutISO = formatCairoISO(now);
      let durationMinutes = calculateDurationMinutes(activeOpenSession.checkIn, checkOutISO);

      if (isOnlineOpen && onlineOutTiming === 'past') {
        const validation = validatePastOnlineCheckOut({
          checkInISO: activeOpenSession.checkIn,
          checkOutDate: activePastOutDate.value,
          checkOutTime: activePastOutTime.value,
          now,
        });
        if (!validation.valid) {
          if (activePastOutError) {
            activePastOutError.textContent = validation.error;
            activePastOutError.hidden = false;
          }
          return;
        }
        checkOutISO = validation.checkOutISO;
        durationMinutes = validation.durationMinutes;
      }

      isSubmitting = true;
      renderHeroState();
      try {
        const isPastOut = isOnlineOpen && onlineOutTiming === 'past';
        const outGeo = isPastOut
          ? { status: 'past_entry', location: null }
          : await captureUserLocation();

        await updateDoc(doc(db, 'attendance_logs', activeOpenSession.id), {
          checkOut: checkOutISO,
          serverCheckOut: serverTimestamp(),
          durationMinutes,
          status: 'completed',
          checkOutLocation: outGeo.location,
          checkOutLocationStatus: outGeo.status,
        });
        onlineOutTiming = 'now';
        if (activePastOutPanel) activePastOutPanel.hidden = true;
        rootEl.querySelectorAll('[data-pa-out-timing]').forEach((b) => {
          b.classList.toggle('is-active', b.dataset.paOutTiming === 'now');
        });
        showToast(`Checked out successfully (${formatDuration(durationMinutes)} recorded). You can start a new session anytime.`);
      } catch (err) {
        console.error('Check-out failed:', err);
        showToast('Could not complete Check-Out. Please try again.', true);
      } finally {
        isSubmitting = false;
        renderHeroState();
      }
      return;
    }

    // Start new Check-In session (or save a completed past Online session)
    const selectedMode = rootEl.querySelector('input[name="paWorkMode"]:checked')?.value || 'On-site';
    const notes = sessionNotesInput.value.trim();
    const isOnlinePast = selectedMode === 'Online' && onlineInTiming === 'past';

    let checkInISO = formatCairoISO(now);
    let checkOutISO = null;
    let dateKey = getCairoDateKey(now);
    let durationMinutes = 0;
    let status = 'open';

    if (isOnlinePast) {
      const includeOut = Boolean(pastIncludeCheckOut?.checked);
      const validation = validatePastOnlineSession({
        checkInDate: pastCheckInDate.value,
        checkInTime: pastCheckInTime.value,
        checkOutDate: pastCheckOutDate.value,
        checkOutTime: pastCheckOutTime.value,
        includeCheckOut: includeOut,
        now,
      });
      if (!validation.valid) {
        if (pastOnlineError) {
          pastOnlineError.textContent = validation.error;
          pastOnlineError.hidden = false;
        }
        return;
      }
      checkInISO = validation.checkInISO;
      checkOutISO = validation.checkOutISO;
      dateKey = validation.dateKey;
      durationMinutes = validation.durationMinutes;
      status = includeOut ? 'completed' : 'open';
    }

    isSubmitting = true;
    renderHeroState();
    try {
      const existingSnap = await getDocs(
        query(collection(db, 'attendance_logs'), where('userId', '==', currentUser.uid))
      );
      const existingOpen = existingSnap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((item) => item.status === 'open')
        .sort((a, b) => String(b.checkIn || '').localeCompare(String(a.checkIn || '')));

      if (existingOpen.length > 0) {
        activeOpenSession = existingOpen[0];
        openSessionsCount = existingOpen.length;
        showToast('You already have an open session. Please Check Out before starting a new session.', true);
        return;
      }

      // Capture the user's current GPS location at check-in time (for both Online & Offline)
      const geo = await captureUserLocation();

      await addDoc(collection(db, 'attendance_logs'), {
        userId: currentUser.uid,
        userName: currentUser.name || currentUser.email,
        timezone: CAIRO_TIMEZONE,
        date: dateKey,
        checkIn: checkInISO,
        checkOut: checkOutISO,
        serverCheckIn: serverTimestamp(),
        serverCheckOut: status === 'completed' ? serverTimestamp() : null,
        durationMinutes,
        workMode: normalizeWorkMode(selectedMode),
        notes,
        status,
        checkInLocation: geo.location,
        checkInLocationStatus: geo.status,
        checkOutLocation: null,
        checkOutLocationStatus: null,
        editedBy: null,
        editReason: null,
      });

      sessionNotesInput.value = '';
      if (isOnlinePast) {
        onlineInTiming = 'now';
        syncOnlineTimingUI();
      }
      const locNote =
        geo.status === 'captured'
          ? ' · Location saved'
          : geo.status === 'denied'
            ? ' · Location permission denied'
            : '';
      if (status === 'completed') {
        showToast(`Past Online session saved (${formatDuration(durationMinutes)} on ${formatCairoDisplayDate(dateKey)})${locNote}.`);
      } else {
        showToast(`Checked in (${getWorkModeLabel(selectedMode)}) at ${formatCairoDisplayTime(checkInISO)} Cairo time${locNote}.`);
      }
    } catch (err) {
      console.error('Check-in failed:', err);
      showToast('Could not save session. Please verify Firestore rules and your connection.', true);
    } finally {
      isSubmitting = false;
      renderHeroState();
    }
  });

  // Initial render + 1-second live clock & elapsed ticker
  syncFilterVisibility();
  renderHeroState();
  renderPersonalMetricsAndTable();
  setInterval(renderHeroState, 1000);

  if (readOnlyPreview || !db) return;

  // Real-time Firestore subscription for personal logs
  // Uses single-field where('userId') + client-side sort so Check-In/Check-Out works
  // immediately without waiting for manual Firestore composite index creation.
  const logsQuery = query(
    collection(db, 'attendance_logs'),
    where('userId', '==', currentUser.uid)
  );

  onSnapshot(
    logsQuery,
    (snapshot) => {
      logsLoaded = true;
      personalLogs = snapshot.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .sort((a, b) => String(b.checkIn || '').localeCompare(String(a.checkIn || '')));
      const openList = personalLogs.filter((item) => item.status === 'open');
      openSessionsCount = openList.length;
      activeOpenSession = openList[0] || null;
      renderHeroState();
      renderPersonalMetricsAndTable();
    },
    (err) => {
      console.error('Personal logs listener error:', err);
      showToast('Failed to load personal attendance logs. Check Firestore indexes/rules.', true);
    }
  );
}

/* ==========================================================================
   Member Dashboard Entrypoint (HTML/dashboard.html)
   ========================================================================== */
function initMemberDashboard() {
  const loadingEl = document.getElementById('pageLoadingState');
  const contentEl = document.getElementById('dashboardContent');
  const configBanner = document.getElementById('firebaseConfigBanner');
  const rootEl = document.getElementById('personalAttendanceRoot');

  initTopbarClockAndNetwork();
  initChangePasswordModal({
    onSuccess: (message) => showToast(message),
  });

  function applyDashboardRoleHeader(role) {
    const workspaceEl = document.getElementById('topbarWorkspaceLabel');
    const roleLabelEl = document.getElementById('dashboardRoleLabel');
    const isTrackHead = role === 'track_head';
    if (workspaceEl) {
      workspaceEl.textContent = isTrackHead ? 'Head of Track Workspace' : 'Academic Supervisor Workspace';
    }
    if (roleLabelEl) {
      roleLabelEl.textContent = isTrackHead ? 'Head of Track Attendance' : 'Academic Supervisor Attendance';
    }
    document.title = isTrackHead
      ? 'Head of Track Dashboard — Digi Attendance'
      : 'Academic Supervisor Dashboard — Digi Attendance';
  }

  requireAuth({
    allowedRoles: ['member', 'track_head', 'manager', 'admin'],
    onUnconfigured() {
      if (configBanner) configBanner.hidden = false;
      if (loadingEl) loadingEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      setTopbarUser({ name: 'Setup Preview', role: 'member' });
      applyDashboardRoleHeader('member');
      mountPersonalAttendance(rootEl, { uid: 'preview', name: 'Setup Preview', email: '' }, { readOnlyPreview: true });
    },
    onReady({ profile }) {
      if (loadingEl) loadingEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      setTopbarUser(profile);
      applyDashboardRoleHeader(profile.role);
      mountPersonalAttendance(rootEl, profile, { readOnlyPreview: false });
    },
  });
}

/* ==========================================================================
   Manager & Admin Dashboard Entrypoint (HTML/manager.html)
   ========================================================================== */
function initManagerDashboard() {
  const loadingEl = document.getElementById('pageLoadingState');
  const contentEl = document.getElementById('managerContent');
  const configBanner = document.getElementById('firebaseConfigBanner');
  const usersTabBtn = document.getElementById('usersTabBtn');

  initTopbarClockAndNetwork();
  initChangePasswordModal({
    onSuccess: (message) => showToast(message),
  });

  // Tab switching
  const tabBtns = Array.from(document.querySelectorAll('.tab-btn[data-tab]'));
  const panels = {
    overview: document.getElementById('panel-overview'),
    logs: document.getElementById('panel-logs'),
    'my-attendance': document.getElementById('panel-my-attendance'),
    users: document.getElementById('panel-users'),
  };

  function activateTab(tabName) {
    tabBtns.forEach((btn) => {
      const isMatch = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-selected', String(isMatch));
    });
    Object.entries(panels).forEach(([key, panel]) => {
      if (panel) panel.hidden = key !== tabName;
    });
  }

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab));
  });

  document.getElementById('overviewGoToLogsBtn')?.addEventListener('click', () => {
    activateTab('logs');
  });

  // Modal helpers
  function openModal(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = false;
  }

  function closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  ['editLogModal', 'addUserModal', 'editUserModal'].forEach((modalId) => {
    const modal = document.getElementById(modalId);
    modal?.addEventListener('click', (e) => {
      if (e.target === modal) closeModal(modalId);
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      ['editLogModal', 'addUserModal', 'editUserModal'].forEach(closeModal);
    }
  });

  // Shared Manager State
  let currentUser = null;
  let readOnlyPreview = false;
  let allUsers = [];
  let allLogs = [];

  // Overview DOM
  const tabLiveCount = document.getElementById('tabLiveCount');
  const tabLogsCount = document.getElementById('tabLogsCount');
  const tabUsersCount = document.getElementById('tabUsersCount');
  const mgrStaleAlert = document.getElementById('mgrStaleAlert');
  const kpiCheckedIn = document.getElementById('mgrKpiCheckedIn');
  const kpiCheckedOut = document.getElementById('mgrKpiCheckedOut');
  const kpiTotalDays = document.getElementById('mgrKpiTotalDays');
  const kpiTotalDaysSub = document.getElementById('mgrKpiTotalDaysSub');
  const kpiMonthHours = document.getElementById('mgrKpiMonthHours');
  const kpiMonthHoursSub = document.getElementById('mgrKpiMonthHoursSub');
  const rosterSearch = document.getElementById('rosterSearch');
  const rosterStatusFilter = document.getElementById('rosterStatusFilter');
  const liveRosterGrid = document.getElementById('liveRosterGrid');

  // Dashboard (KPIs, Interactive Charts, Member Summary + Logs & Export) DOM
  const dashKpiTotalDays = document.getElementById('dashKpiTotalDays');
  const dashKpiTotalDaysSub = document.getElementById('dashKpiTotalDaysSub');
  const dashKpiTotalHours = document.getElementById('dashKpiTotalHours');
  const dashKpiTotalHoursSub = document.getElementById('dashKpiTotalHoursSub');
  const dashKpiMembers = document.getElementById('dashKpiMembers');
  const dashKpiMembersSub = document.getElementById('dashKpiMembersSub');
  const dashKpiSessions = document.getElementById('dashKpiSessions');
  const dashKpiSessionsSub = document.getElementById('dashKpiSessionsSub');
  const dashMemberChart = document.getElementById('dashMemberChart');
  const dashAnalyticsChart = document.getElementById('dashAnalyticsChart');
  const dashSecondChartTitle = document.getElementById('dashSecondChartTitle');
  const dashChartTooltip = document.getElementById('dashChartTooltip');

  let memberChartMetric = 'hours'; // 'hours' | 'days'
  let analyticsChartView = 'split'; // 'split' | 'trend'

  const filterMember = document.getElementById('mgrFilterMember');
  const filterPeriodMode = document.getElementById('mgrFilterPeriodMode');
  const filterMonthWrap = document.getElementById('mgrFilterMonthWrap');
  const filterStartWrap = document.getElementById('mgrFilterStartWrap');
  const filterEndWrap = document.getElementById('mgrFilterEndWrap');
  const filterMonth = document.getElementById('mgrFilterMonth');
  const filterStart = document.getElementById('mgrFilterStart');
  const filterEnd = document.getElementById('mgrFilterEnd');
  const filterStatus = document.getElementById('mgrFilterStatus');
  const filterWorkMode = document.getElementById('mgrFilterWorkMode');
  const filterResetBtn = document.getElementById('mgrFilterResetBtn');
  const filteredSummaryBar = document.getElementById('mgrFilteredSummaryBar');
  const summaryPeriodBadge = document.getElementById('mgrSummaryPeriodBadge');
  const memberSummaryBody = document.getElementById('mgrMemberSummaryBody');
  const logsTableBody = document.getElementById('mgrLogsTableBody');
  const exportLogsCsvBtn = document.getElementById('exportLogsCsvBtn');
  const exportSummaryCsvBtn = document.getElementById('exportSummaryCsvBtn');

  // Users DOM
  const usersTableBody = document.getElementById('usersTableBody');
  const openAddUserModalBtn = document.getElementById('openAddUserModalBtn');

  // Initialize default filter values in Africa/Cairo
  filterMonth.value = getCairoMonthKey();
  filterStart.value = getCairoDateKey();
  filterEnd.value = getCairoDateKey();

  function syncLogsFilterVisibility() {
    const mode = filterPeriodMode.value;
    filterMonthWrap.hidden = mode !== 'month';
    filterStartWrap.hidden = mode !== 'range';
    filterEndWrap.hidden = mode !== 'range';
  }

  // Exclude Admin accounts from Manager Dashboard & Live Team Overview
  function getManagedUsers() {
    return allUsers.filter((u) => u.role !== 'admin');
  }

  function getManagedLogs() {
    const adminIds = new Set(allUsers.filter((u) => u.role === 'admin').map((u) => u.uid));
    return allLogs.filter((l) => !adminIds.has(l.userId));
  }

  function getFilteredLogs() {
    return filterAttendanceLogs(getManagedLogs(), {
      userId: filterMember.value,
      periodMode: filterPeriodMode.value,
      month: filterMonth.value,
      startDate: filterStart.value,
      endDate: filterEnd.value,
      status: filterStatus.value,
      workMode: filterWorkMode.value,
    });
  }

  function getActivePeriodLabel() {
    const mode = filterPeriodMode.value;
    if (mode === 'month' && filterMonth.value) return filterMonth.value;
    if (mode === 'range') {
      return `${filterStart.value || 'Start'} to ${filterEnd.value || 'End'}`;
    }
    return 'All Time';
  }

  function populateMemberFilterDropdown() {
    const prev = filterMember.value;
    const sorted = [...getManagedUsers()].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    filterMember.innerHTML =
      '<option value="">All Academic Supervisors &amp; Heads of Track</option>' +
      sorted
        .map((u) => {
          const suffix = u.isActive === false ? ' (Deactivated)' : '';
          return `<option value="${escapeHtml(u.uid)}">${escapeHtml(u.name || u.email)} — ${escapeHtml(formatRoleLabel(u.role))}${suffix}</option>`;
        })
        .join('');
    filterMember.value = prev;
  }

  function renderOverview() {
    const now = new Date();
    const managedUsers = getManagedUsers();
    const managedLogs = getManagedLogs();
    const activeUsers = managedUsers.filter((u) => u.isActive === true);

    // Map open sessions by userId (excluding admin logs)
    const openByUser = new Map();
    for (const log of managedLogs) {
      if (log.status === 'open' && !openByUser.has(log.userId)) {
        openByUser.set(log.userId, log);
      }
    }

    let checkedInCount = 0;
    let staleCount = 0;
    const staleList = [];

    for (const u of activeUsers) {
      const openLog = openByUser.get(u.uid);
      if (openLog) {
        checkedInCount += 1;
        if (isSessionStale(openLog.checkIn, now)) {
          staleCount += 1;
          staleList.push({ user: u, log: openLog });
        }
      }
    }

    const checkedOutCount = Math.max(0, activeUsers.length - checkedInCount);
    const currentMonthKey = getCairoMonthKey(now);
    const currentMonthLogs = filterAttendanceLogs(managedLogs, {
      periodMode: 'month',
      month: currentMonthKey,
    });
    const monthMemberSummaries = computeMemberSummaries(currentMonthLogs, activeUsers, {
      includeAllUsers: true,
    });
    const monthSummaryByUser = new Map(monthMemberSummaries.map((item) => [item.userId, item]));

    let teamMonthOfflineDays = 0;
    let teamMonthOnlineDays = 0;
    let teamMonthOfflineMins = 0;
    let teamMonthOnlineMins = 0;
    for (const item of monthMemberSummaries) {
      teamMonthOfflineDays += item.offlineDays;
      teamMonthOnlineDays += item.onlineDays;
      teamMonthOfflineMins += item.offlineMinutes;
      teamMonthOnlineMins += item.onlineMinutes;
    }
    const teamMonthTotalDays = teamMonthOfflineDays + teamMonthOnlineDays;
    const teamMonthTotalMins = teamMonthOfflineMins + teamMonthOnlineMins;

    tabLiveCount.textContent = String(checkedInCount);
    kpiCheckedIn.textContent = String(checkedInCount);
    kpiCheckedOut.textContent = String(checkedOutCount);
    if (kpiTotalDays) {
      kpiTotalDays.textContent = `${teamMonthTotalDays} ${teamMonthTotalDays === 1 ? 'day' : 'days'}`;
    }
    if (kpiTotalDaysSub) {
      kpiTotalDaysSub.textContent = `${teamMonthOfflineDays} offline · ${teamMonthOnlineDays} online`;
    }
    kpiMonthHours.textContent = formatDuration(teamMonthTotalMins);
    if (kpiMonthHoursSub) {
      kpiMonthHoursSub.textContent = `${formatDuration(teamMonthOfflineMins)} offline · ${formatDuration(teamMonthOnlineMins)} online`;
    }

    if (staleList.length > 0) {
      const names = staleList.map((s) => escapeHtml(s.user.name || s.log.userName)).join(', ');
      mgrStaleAlert.hidden = false;
      mgrStaleAlert.innerHTML = `
        <div>
          <strong>${staleList.length} open session${staleList.length > 1 ? 's' : ''} exceeded ${STALE_SESSION_HOURS} hours:</strong>
          ${names}. Review and close/adjust ${staleList.length > 1 ? 'these records' : 'this record'} below so total hours stay accurate.
        </div>
      `;
    } else {
      mgrStaleAlert.hidden = true;
    }

    // Show ONLY users who currently have an active open session (excluding admin)
    const searchVal = (rosterSearch.value || '').trim().toLowerCase();
    const stateFilter = rosterStatusFilter.value;

    const activeOpenUsers = activeUsers
      .filter((u) => {
        const openLog = openByUser.get(u.uid);
        if (!openLog) return false;
        if (searchVal) {
          const hay = `${u.name || ''} ${u.email || ''}`.toLowerCase();
          if (!hay.includes(searchVal)) return false;
        }
        const isStale = isSessionStale(openLog.checkIn, now);
        if (stateFilter === 'stale' && !isStale) return false;
        return true;
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || ''));

    if (activeOpenUsers.length === 0) {
      liveRosterGrid.innerHTML = `
        <div class="empty-state" style="grid-column: 1 / -1;">
          ${checkedInCount === 0 ? 'No team members currently have an active open session.' : 'No active open sessions match the current filter.'}
        </div>
      `;
    } else {
      liveRosterGrid.innerHTML = activeOpenUsers
        .map((u) => {
          const openLog = openByUser.get(u.uid);
          const stale = isSessionStale(openLog.checkIn, now);
          const stats = monthSummaryByUser.get(u.uid) || {
            totalDays: 0,
            totalMinutes: 0,
            offlineDays: 0,
            offlineMinutes: 0,
            onlineDays: 0,
            onlineMinutes: 0,
          };

          const statusHtml = stale
            ? '<span class="badge badge-stale"><span class="badge-dot"></span>Stale (&gt;16h)</span>'
            : '<span class="badge badge-active"><span class="badge-dot"></span>Checked In</span>';

          return `
            <article class="roster-card${stale ? ' is-stale' : ''}">
              <div class="roster-card-head">
                <div>
                  <div class="cell-primary">${escapeHtml(u.name || u.email)}</div>
                  <span class="cell-secondary">${escapeHtml(formatRoleLabel(u.role))}</span>
                </div>
                ${statusHtml}
              </div>

              <div class="roster-card-meta">
                <span><strong>Mode:</strong> ${escapeHtml(getWorkModeLabel(openLog.workMode))}</span>
                <span class="tabular-nums"><strong>Started:</strong> ${escapeHtml(formatCairoDisplayDate(openLog.date))} · ${escapeHtml(formatCairoDisplayTime(openLog.checkIn))}</span>
                <span class="tabular-nums"><strong>Elapsed:</strong> ${escapeHtml(formatDuration(calculateDurationMinutes(openLog.checkIn, now)))}</span>
                <span><strong>Location:</strong> ${
                  openLog.checkInLocation && typeof openLog.checkInLocation.lat === 'number'
                    ? `<a href="https://www.google.com/maps?q=${encodeURIComponent(`${openLog.checkInLocation.lat},${openLog.checkInLocation.lng}`)}" target="_blank" rel="noopener noreferrer">View Map (${openLog.checkInLocation.lat.toFixed(4)}, ${openLog.checkInLocation.lng.toFixed(4)})</a>`
                    : openLog.checkInLocationStatus === 'denied'
                      ? 'Permission denied'
                      : 'Not captured'
                }</span>
                ${openLog.notes ? `<span><strong>Note:</strong> ${escapeHtml(openLog.notes)}</span>` : ''}
              </div>

              <div class="roster-stats-grid" aria-label="Monthly Totals">
                <div class="roster-stat-box is-total">
                  <span class="roster-stat-label">Total</span>
                  <span class="roster-stat-val">${stats.totalDays} ${stats.totalDays === 1 ? 'day' : 'days'}</span>
                  <span class="roster-stat-sub">${escapeHtml(formatDuration(stats.totalMinutes))}</span>
                </div>
                <div class="roster-stat-box">
                  <span class="roster-stat-label">Offline</span>
                  <span class="roster-stat-val">${stats.offlineDays} ${stats.offlineDays === 1 ? 'day' : 'days'}</span>
                  <span class="roster-stat-sub">${escapeHtml(formatDuration(stats.offlineMinutes))}</span>
                </div>
                <div class="roster-stat-box">
                  <span class="roster-stat-label">Online</span>
                  <span class="roster-stat-val">${stats.onlineDays} ${stats.onlineDays === 1 ? 'day' : 'days'}</span>
                  <span class="roster-stat-sub">${escapeHtml(formatDuration(stats.onlineMinutes))}</span>
                </div>
              </div>

              <div>
                <button type="button" class="btn btn-secondary btn-sm" data-edit-log-id="${escapeHtml(openLog.id)}">
                  Close / Adjust Session
                </button>
              </div>
            </article>
          `;
        })
        .join('');
    }
  }

  // Floating Tooltip helpers for Interactive Dashboard Charts
  function showChartTooltip(html, clientX, clientY) {
    if (!dashChartTooltip) return;
    dashChartTooltip.innerHTML = html;
    dashChartTooltip.hidden = false;
    const pad = 14;
    const tipRect = dashChartTooltip.getBoundingClientRect();
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + tipRect.width > window.innerWidth - 12) {
      left = Math.max(12, clientX - tipRect.width - pad);
    }
    if (top + tipRect.height > window.innerHeight - 12) {
      top = Math.max(12, clientY - tipRect.height - pad);
    }
    dashChartTooltip.style.left = `${left}px`;
    dashChartTooltip.style.top = `${top}px`;
  }

  function hideChartTooltip() {
    if (dashChartTooltip) dashChartTooltip.hidden = true;
  }

  // Chart Toggle listeners
  document.querySelectorAll('[data-member-metric]').forEach((btn) => {
    btn.addEventListener('click', () => {
      memberChartMetric = btn.dataset.memberMetric;
      document.querySelectorAll('[data-member-metric]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.memberMetric === memberChartMetric);
      });
      renderLogsTable();
    });
  });

  document.querySelectorAll('[data-analytics-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      analyticsChartView = btn.dataset.analyticsView;
      document.querySelectorAll('[data-analytics-view]').forEach((b) => {
        b.classList.toggle('is-active', b.dataset.analyticsView === analyticsChartView);
      });
      renderLogsTable();
    });
  });

  function renderDashboardCharts(memberSummaries, filteredLogs) {
    // 1) Interactive Stacked Bar Chart by Member (Offline vs Online)
    if (dashMemberChart) {
      if (memberSummaries.length === 0) {
        dashMemberChart.innerHTML = '<div class="empty-state">No member data available for the selected filters.</div>';
      } else {
        const isDays = memberChartMetric === 'days';
        const sorted = [...memberSummaries].sort((a, b) =>
          isDays ? b.totalDays - a.totalDays || b.totalMinutes - a.totalMinutes : b.totalMinutes - a.totalMinutes
        );
        const maxVal = Math.max(
          1,
          ...sorted.map((item) => (isDays ? item.totalDays : item.totalMinutes))
        );
        const selectedId = filterMember.value;

        dashMemberChart.innerHTML = sorted
          .map((item) => {
            const offVal = isDays ? item.offlineDays : item.offlineMinutes;
            const onVal = isDays ? item.onlineDays : item.onlineMinutes;
            const totVal = isDays ? item.totalDays : item.totalMinutes;
            const offPct = (offVal / maxVal) * 100;
            const onPct = (onVal / maxVal) * 100;
            const totalLabel = isDays
              ? `${totVal} ${totVal === 1 ? 'day' : 'days'}`
              : formatDuration(totVal);

            return `
              <div
                class="bar-row${selectedId === item.userId ? ' is-selected' : ''}"
                data-chart-member-id="${escapeHtml(item.userId)}"
                data-tip-name="${escapeHtml(item.name)}"
                data-tip-off="${item.offlineDays}d · ${escapeHtml(formatDuration(item.offlineMinutes))}"
                data-tip-on="${item.onlineDays}d · ${escapeHtml(formatDuration(item.onlineMinutes))}"
                data-tip-tot="${item.totalDays}d · ${escapeHtml(formatDuration(item.totalMinutes))}"
              >
                <span class="bar-label" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span>
                <div class="bar-track">
                  <div class="bar-seg-offline" style="width: ${offPct.toFixed(2)}%"></div>
                  <div class="bar-seg-online" style="width: ${onPct.toFixed(2)}%"></div>
                </div>
                <span class="bar-total">${escapeHtml(totalLabel)}</span>
              </div>
            `;
          })
          .join('');

        dashMemberChart.querySelectorAll('.bar-row').forEach((row) => {
          row.addEventListener('mousemove', (e) => {
            const html = `
              <strong>${escapeHtml(row.dataset.tipName)}</strong>
              <div>Offline: <span class="tt-mono">${escapeHtml(row.dataset.tipOff)}</span></div>
              <div>Online: <span class="tt-mono">${escapeHtml(row.dataset.tipOn)}</span></div>
              <div>Total: <span class="tt-mono">${escapeHtml(row.dataset.tipTot)}</span></div>
            `;
            showChartTooltip(html, e.clientX, e.clientY);
          });
          row.addEventListener('mouseleave', hideChartTooltip);
          row.addEventListener('click', () => {
            const uid = row.dataset.chartMemberId;
            filterMember.value = filterMember.value === uid ? '' : uid;
            hideChartTooltip();
            renderLogsTable();
          });
        });
      }
    }

    // 2) Interactive Mode Split Donut OR Daily Hours Trend Chart
    if (dashAnalyticsChart) {
      if (analyticsChartView === 'split') {
        if (dashSecondChartTitle) dashSecondChartTitle.textContent = 'Offline vs. Online Share';
        let offMins = 0;
        let onMins = 0;
        let offDays = 0;
        let onDays = 0;
        for (const item of memberSummaries) {
          offMins += item.offlineMinutes;
          onMins += item.onlineMinutes;
          offDays += item.offlineDays;
          onDays += item.onlineDays;
        }
        const totalMins = offMins + onMins;
        const offPct = totalMins > 0 ? Math.round((offMins / totalMins) * 100) : 0;
        const onPct = totalMins > 0 ? 100 - offPct : 0;

        const r = 74;
        const c = 2 * Math.PI * r;
        const offLen = totalMins > 0 ? (offMins / totalMins) * c : 0;
        const onLen = totalMins > 0 ? (onMins / totalMins) * c : 0;

        dashAnalyticsChart.innerHTML = `
          <div class="donut-layout">
            <div class="donut-svg-wrap">
              <svg class="donut-svg" viewBox="0 0 184 184" aria-label="Offline vs Online Hours Share">
                <circle cx="92" cy="92" r="${r}" fill="none" stroke="#EEF1F4" stroke-width="24"></circle>
                ${
                  totalMins > 0
                    ? `
                      <circle
                        class="donut-slice"
                        cx="92" cy="92" r="${r}"
                        stroke="#0096FF"
                        stroke-dasharray="${offLen.toFixed(2)} ${c.toFixed(2)}"
                        stroke-dashoffset="0"
                        data-donut-label="On-site (Offline)"
                        data-donut-val="${escapeHtml(formatDuration(offMins))}"
                        data-donut-sub="${offPct}% · ${offDays} ${offDays === 1 ? 'day' : 'days'}"
                      ></circle>
                      <circle
                        class="donut-slice"
                        cx="92" cy="92" r="${r}"
                        stroke="#0A0F16"
                        stroke-dasharray="${onLen.toFixed(2)} ${c.toFixed(2)}"
                        stroke-dashoffset="${(-offLen).toFixed(2)}"
                        data-donut-label="Online"
                        data-donut-val="${escapeHtml(formatDuration(onMins))}"
                        data-donut-sub="${onPct}% · ${onDays} ${onDays === 1 ? 'day' : 'days'}"
                      ></circle>
                    `
                    : ''
                }
              </svg>
              <div class="donut-center">
                <span id="donutCenterVal" class="donut-center-val">${escapeHtml(formatDuration(totalMins))}</span>
                <span id="donutCenterLbl" class="donut-center-lbl">Total Hours</span>
              </div>
            </div>

            <div class="donut-stats">
              <div class="donut-stat-item" data-donut-filter="On-site">
                <div class="donut-stat-top">
                  <span class="chart-legend-item"><span class="legend-swatch is-offline"></span>On-site (Offline)</span>
                  <span class="tabular-nums">${offPct}%</span>
                </div>
                <div class="donut-stat-meta">${offDays} ${offDays === 1 ? 'day' : 'days'} · ${escapeHtml(formatDuration(offMins))}</div>
              </div>

              <div class="donut-stat-item" data-donut-filter="Online">
                <div class="donut-stat-top">
                  <span class="chart-legend-item"><span class="legend-swatch is-online"></span>Online</span>
                  <span class="tabular-nums">${onPct}%</span>
                </div>
                <div class="donut-stat-meta">${onDays} ${onDays === 1 ? 'day' : 'days'} · ${escapeHtml(formatDuration(onMins))}</div>
              </div>
            </div>
          </div>
        `;

        const centerVal = dashAnalyticsChart.querySelector('#donutCenterVal');
        const centerLbl = dashAnalyticsChart.querySelector('#donutCenterLbl');
        dashAnalyticsChart.querySelectorAll('.donut-slice').forEach((slice) => {
          slice.addEventListener('mousemove', (e) => {
            if (centerVal) centerVal.textContent = slice.dataset.donutVal;
            if (centerLbl) centerLbl.textContent = slice.dataset.donutLabel;
            showChartTooltip(
              `<strong>${escapeHtml(slice.dataset.donutLabel)}</strong><div class="tt-mono">${escapeHtml(slice.dataset.donutVal)} (${escapeHtml(slice.dataset.donutSub)})</div>`,
              e.clientX,
              e.clientY
            );
          });
          slice.addEventListener('mouseleave', () => {
            if (centerVal) centerVal.textContent = formatDuration(totalMins);
            if (centerLbl) centerLbl.textContent = 'Total Hours';
            hideChartTooltip();
          });
        });

        dashAnalyticsChart.querySelectorAll('[data-donut-filter]').forEach((item) => {
          item.addEventListener('click', () => {
            const mode = item.dataset.donutFilter;
            filterWorkMode.value = filterWorkMode.value === mode ? '' : mode;
            renderLogsTable();
          });
        });
      } else {
        if (dashSecondChartTitle) dashSecondChartTitle.textContent = 'Daily Approved Hours Trend';
        // Aggregate approved minutes by Cairo date
        const byDate = new Map();
        for (const log of filteredLogs) {
          if (log.status === 'open' || !log.date) continue;
          const entry = byDate.get(log.date) || { date: log.date, offline: 0, online: 0, total: 0 };
          const mins = Math.max(0, Number(log.durationMinutes) || 0);
          const mode = normalizeWorkMode(log.workMode);
          if (mode === 'On-site') entry.offline += mins;
          else if (mode === 'Online') entry.online += mins;
          entry.total += mins;
          byDate.set(log.date, entry);
        }

        const series = Array.from(byDate.values())
          .sort((a, b) => a.date.localeCompare(b.date))
          .slice(-14);

        if (series.length === 0) {
          dashAnalyticsChart.innerHTML = '<div class="empty-state">No approved sessions in this period to plot daily trend.</div>';
          return;
        }

        const width = 460;
        const height = 220;
        const padLeft = 38;
        const padRight = 12;
        const padTop = 16;
        const padBottom = 34;
        const plotW = width - padLeft - padRight;
        const plotH = height - padTop - padBottom;
        const maxMins = Math.max(60, ...series.map((s) => s.total));
        const slotW = plotW / series.length;
        const barW = Math.min(28, Math.max(10, slotW * 0.56));

        const gridLines = [0, 0.5, 1]
          .map((ratio) => {
            const y = padTop + plotH * (1 - ratio);
            const hrs = ((maxMins * ratio) / 60).toFixed(ratio === 0 ? 0 : 1);
            return `
              <line x1="${padLeft}" y1="${y.toFixed(1)}" x2="${width - padRight}" y2="${y.toFixed(1)}" stroke="#6C7788" stroke-opacity="0.25" stroke-dasharray="3 3" />
              <text x="${padLeft - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6C7788" font-size="10" font-weight="500" font-family="Outfit, sans-serif">${hrs}h</text>
            `;
          })
          .join('');

        const barsSvg = series
          .map((pt, idx) => {
            const xCenter = padLeft + slotW * idx + slotW / 2;
            const xBar = xCenter - barW / 2;
            const offH = (pt.offline / maxMins) * plotH;
            const onH = (pt.online / maxMins) * plotH;
            const yOn = padTop + plotH - onH;
            const yOff = yOn - offH;
            const shortDate = pt.date.slice(5); // MM-DD
            return `
              <g
                class="trend-bar-group"
                data-trend-date="${escapeHtml(formatCairoDisplayDate(pt.date))}"
                data-trend-off="${escapeHtml(formatDuration(pt.offline))}"
                data-trend-on="${escapeHtml(formatDuration(pt.online))}"
                data-trend-tot="${escapeHtml(formatDuration(pt.total))}"
              >
                <rect class="trend-bar-bg" x="${(padLeft + slotW * idx).toFixed(1)}" y="${padTop}" width="${slotW.toFixed(1)}" height="${plotH}" fill="transparent" />
                ${
                  pt.online > 0
                    ? `<rect x="${xBar.toFixed(1)}" y="${yOn.toFixed(1)}" width="${barW.toFixed(1)}" height="${onH.toFixed(1)}" rx="3" fill="#0A0F16" />`
                    : ''
                }
                ${
                  pt.offline > 0
                    ? `<rect x="${xBar.toFixed(1)}" y="${yOff.toFixed(1)}" width="${barW.toFixed(1)}" height="${offH.toFixed(1)}" rx="3" fill="#0096FF" />`
                    : ''
                }
                <text x="${xCenter.toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#6C7788" font-size="10" font-weight="500" font-family="Outfit, sans-serif">${escapeHtml(shortDate)}</text>
              </g>
            `;
          })
          .join('');

        dashAnalyticsChart.innerHTML = `
          <svg class="trend-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" aria-label="Daily Approved Hours Trend">
            ${gridLines}
            ${barsSvg}
          </svg>
        `;

        dashAnalyticsChart.querySelectorAll('.trend-bar-group').forEach((grp) => {
          grp.addEventListener('mousemove', (e) => {
            const html = `
              <strong>${escapeHtml(grp.dataset.trendDate)}</strong>
              <div>Offline: <span class="tt-mono">${escapeHtml(grp.dataset.trendOff)}</span></div>
              <div>Online: <span class="tt-mono">${escapeHtml(grp.dataset.trendOn)}</span></div>
              <div>Total: <span class="tt-mono">${escapeHtml(grp.dataset.trendTot)}</span></div>
            `;
            showChartTooltip(html, e.clientX, e.clientY);
          });
          grp.addEventListener('mouseleave', hideChartTooltip);
        });
      }
    }
  }

  function renderLogsTable() {
    const now = new Date();
    const managedUsers = getManagedUsers();
    const filtered = getFilteredLogs();
    const summary = computeAttendanceSummary(filtered, now);

    tabLogsCount.textContent = String(filtered.length);
    if (summaryPeriodBadge) {
      summaryPeriodBadge.textContent = getActivePeriodLabel();
    }

    const selectedMemberId = filterMember.value;
    const summaryTargetUsers = selectedMemberId
      ? managedUsers.filter((u) => u.uid === selectedMemberId)
      : managedUsers.filter((u) => u.isActive === true);

    const memberSummaries = computeMemberSummaries(filtered, summaryTargetUsers, {
      includeAllUsers: true,
    });

    // Update top 4 Executive Dashboard KPI cards
    let totalOffDays = 0;
    let totalOnDays = 0;
    let totalOffMins = 0;
    let totalOnMins = 0;
    for (const item of memberSummaries) {
      totalOffDays += item.offlineDays;
      totalOnDays += item.onlineDays;
      totalOffMins += item.offlineMinutes;
      totalOnMins += item.onlineMinutes;
    }
    const grandTotalDays = totalOffDays + totalOnDays;
    const grandTotalMins = totalOffMins + totalOnMins;
    const avgSessionMins = summary.completedCount > 0 ? Math.round(grandTotalMins / summary.completedCount) : 0;

    if (dashKpiTotalDays) {
      dashKpiTotalDays.textContent = `${grandTotalDays} ${grandTotalDays === 1 ? 'day' : 'days'}`;
    }
    if (dashKpiTotalDaysSub) {
      dashKpiTotalDaysSub.textContent = `${totalOffDays} offline · ${totalOnDays} online`;
    }
    if (dashKpiTotalHours) {
      dashKpiTotalHours.textContent = formatDuration(grandTotalMins);
    }
    if (dashKpiTotalHoursSub) {
      dashKpiTotalHoursSub.textContent = `${formatDuration(totalOffMins)} offline · ${formatDuration(totalOnMins)} online`;
    }
    if (dashKpiMembers) {
      dashKpiMembers.textContent = String(memberSummaries.length);
    }
    if (dashKpiMembersSub) {
      const loggedCount = memberSummaries.filter((m) => m.totalMinutes > 0).length;
      dashKpiMembersSub.textContent = `${loggedCount} with approved hours in period`;
    }
    if (dashKpiSessions) {
      dashKpiSessions.textContent = String(summary.completedCount);
    }
    if (dashKpiSessionsSub) {
      dashKpiSessionsSub.textContent = `Avg ${formatDuration(avgSessionMins)} / session`;
    }

    // Render Interactive Dashboard Charts
    renderDashboardCharts(memberSummaries, filtered);

    filteredSummaryBar.innerHTML = `
      <div>
        <strong>${filtered.length}</strong> session${filtered.length === 1 ? '' : 's'} shown &middot;
        Approved Total: <strong class="tabular-nums">${escapeHtml(formatDuration(summary.totalApprovedMinutes))}</strong>
        (${summary.completedCount} approved${summary.openCount > 0 ? `, ${summary.openCount} open excluded` : ''})
      </div>
      <div class="text-muted tabular-nums">
        On-site (Offline): ${escapeHtml(formatDuration(summary.byWorkMode['On-site']))} &middot;
        Online: ${escapeHtml(formatDuration(summary.byWorkMode.Online))}
      </div>
    `;

    // Render Member Attendance Summary Table (7 columns — without Role & Live Status)
    if (memberSummaryBody) {
      if (memberSummaries.length === 0) {
        memberSummaryBody.innerHTML = `
          <tr>
            <td colspan="7" class="empty-state">No Academic Supervisors or Heads of Track loaded yet.</td>
          </tr>
        `;
      } else {
        memberSummaryBody.innerHTML = memberSummaries
          .map(
            (item) => `
              <tr>
                <td>
                  <span class="cell-primary">${escapeHtml(item.name)}</span>
                  ${item.email ? `<span class="cell-secondary">${escapeHtml(item.email)}</span>` : ''}
                </td>
                <td class="tabular-nums">${item.offlineDays} ${item.offlineDays === 1 ? 'day' : 'days'}</td>
                <td class="tabular-nums">${escapeHtml(formatDuration(item.offlineMinutes))}</td>
                <td class="tabular-nums">${item.onlineDays} ${item.onlineDays === 1 ? 'day' : 'days'}</td>
                <td class="tabular-nums">${escapeHtml(formatDuration(item.onlineMinutes))}</td>
                <td class="tabular-nums cell-primary">${item.totalDays} ${item.totalDays === 1 ? 'day' : 'days'}</td>
                <td class="tabular-nums cell-primary">${escapeHtml(formatDuration(item.totalMinutes))}</td>
              </tr>
            `
          )
          .join('');
      }
    }

    if (filtered.length === 0) {
      logsTableBody.innerHTML = `
        <tr>
          <td colspan="9" class="empty-state">
            No attendance records match the current filters.
          </td>
        </tr>
      `;
      return;
    }

    logsTableBody.innerHTML = filtered
      .map((log) => {
        const isOpen = log.status === 'open';
        const stale = isOpen && isSessionStale(log.checkIn, now);
        const durationLabel = isOpen
          ? `${formatDuration(calculateDurationMinutes(log.checkIn, now))} (open)`
          : formatDuration(log.durationMinutes);
        const auditHtml = log.editReason
          ? `<span class="cell-secondary"><strong>Audit (${escapeHtml(log.editedBy || 'Academic Director')}):</strong> ${escapeHtml(log.editReason)}</span>`
          : '';
        return `
          <tr>
            <td class="tabular-nums">
              <span class="cell-primary">${escapeHtml(formatCairoDisplayDate(log.date))}</span>
              <span class="cell-secondary">${escapeHtml(log.date)}</span>
            </td>
            <td class="cell-primary">${escapeHtml(log.userName || 'Unknown')}</td>
            <td class="tabular-nums">${escapeHtml(formatCairoDisplayTime(log.checkIn))}</td>
            <td class="tabular-nums">${log.checkOut ? escapeHtml(formatCairoDisplayTime(log.checkOut)) : '—'}</td>
            <td class="tabular-nums cell-primary">${escapeHtml(durationLabel)}</td>
            <td>${escapeHtml(getWorkModeLabel(log.workMode))}</td>
            <td>${renderStatusBadge(log.status, stale)}</td>
            <td>${renderLocationCellHtml(log.checkInLocation, log.checkInLocationStatus)}</td>
            <td class="cell-notes">
              ${log.notes ? escapeHtml(log.notes) : '<span class="text-muted">—</span>'}
              ${auditHtml}
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderUsersTable() {
    const activeCount = allUsers.filter((u) => u.isActive === true).length;
    tabUsersCount.textContent = String(activeCount);

    if (allUsers.length === 0) {
      usersTableBody.innerHTML = `
        <tr>
          <td colspan="6" class="empty-state">No user accounts loaded yet.</td>
        </tr>
      `;
      return;
    }

    const sorted = [...allUsers].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    usersTableBody.innerHTML = sorted
      .map((u) => {
        const isActive = u.isActive === true;
        const isSelf = currentUser && u.uid === currentUser.uid;
        return `
          <tr>
            <td class="cell-primary">${escapeHtml(u.name || '—')}${isSelf ? ' <span class="text-muted">(You)</span>' : ''}</td>
            <td>${escapeHtml(u.email || '—')}</td>
            <td><span class="badge badge-completed">${escapeHtml(formatRoleLabel(u.role))}</span></td>
            <td>
              ${
                isActive
                  ? '<span class="badge badge-active"><span class="badge-dot"></span>Active</span>'
                  : '<span class="badge badge-inactive">Deactivated</span>'
              }
            </td>
            <td class="tabular-nums">${u.createdAt ? escapeHtml(formatCairoDisplayDate(u.createdAt)) : '—'}</td>
            <td>
              <div class="table-actions">
                <button type="button" class="btn btn-secondary btn-sm" data-edit-user-id="${escapeHtml(u.uid)}">
                  Edit
                </button>
                <button
                  type="button"
                  class="btn ${isActive ? 'btn-danger-outline' : 'btn-secondary'} btn-sm"
                  data-toggle-user-id="${escapeHtml(u.uid)}"
                  ${isSelf ? 'disabled title="You cannot deactivate your own account"' : ''}
                >
                  ${isActive ? 'Deactivate' : 'Reactivate'}
                </button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  /* ========================================================================
     Edit / Close Attendance Session Modal Logic
     ======================================================================== */
  const editLogForm = document.getElementById('editLogForm');
  const editLogIdInput = document.getElementById('editLogId');
  const editLogMemberBanner = document.getElementById('editLogMemberBanner');
  const editLogError = document.getElementById('editLogError');
  const editCheckInDate = document.getElementById('editCheckInDate');
  const editCheckInTime = document.getElementById('editCheckInTime');
  const editCheckOutDate = document.getElementById('editCheckOutDate');
  const editCheckOutTime = document.getElementById('editCheckOutTime');
  const editDurationPreview = document.getElementById('editDurationPreview');
  const editWorkMode = document.getElementById('editWorkMode');
  const editNotes = document.getElementById('editNotes');
  const editReason = document.getElementById('editReason');
  const editLogSubmitBtn = document.getElementById('editLogSubmitBtn');

  function updateEditDurationPreview() {
    try {
      const inISO = cairoWallClockToISO(editCheckInDate.value, editCheckInTime.value);
      const outISO = cairoWallClockToISO(editCheckOutDate.value, editCheckOutTime.value);
      if (Date.parse(outISO) <= Date.parse(inISO)) {
        editDurationPreview.textContent = 'Check-Out must be after Check-In';
        return;
      }
      const mins = calculateDurationMinutes(inISO, outISO);
      editDurationPreview.textContent = `${formatDuration(mins)} (${mins} min)`;
    } catch {
      editDurationPreview.textContent = '—';
    }
  }

  [editCheckInDate, editCheckInTime, editCheckOutDate, editCheckOutTime].forEach((el) => {
    el?.addEventListener('change', updateEditDurationPreview);
  });

  function openEditLogModal(logId) {
    const log = allLogs.find((item) => item.id === logId);
    if (!log) return;

    editLogError.hidden = true;
    editLogIdInput.value = log.id;
    editLogMemberBanner.innerHTML = `
      <div>
        <strong>${escapeHtml(log.userName || 'Academic Supervisor')}</strong> &middot;
        Current status: <strong>${escapeHtml(log.status)}</strong>
      </div>
    `;

    const inParts = isoToCairoInputParts(log.checkIn);
    editCheckInDate.value = inParts.date;
    editCheckInTime.value = inParts.time;

    const outParts = log.checkOut
      ? isoToCairoInputParts(log.checkOut)
      : isoToCairoInputParts(formatCairoISO(new Date()));
    editCheckOutDate.value = outParts.date;
    editCheckOutTime.value = outParts.time;

    editWorkMode.value = normalizeWorkMode(log.workMode);
    editNotes.value = log.notes || '';
    editReason.value = '';

    updateEditDurationPreview();
    openModal('editLogModal');
  }

  // Event delegation for Edit / Close buttons in Roster and Logs table
  document.addEventListener('click', (e) => {
    const editLogBtn = e.target.closest('[data-edit-log-id]');
    if (editLogBtn) {
      openEditLogModal(editLogBtn.dataset.editLogId);
      return;
    }

    const editUserBtn = e.target.closest('[data-edit-user-id]');
    if (editUserBtn) {
      openEditUserModal(editUserBtn.dataset.editUserId);
      return;
    }

    const toggleUserBtn = e.target.closest('[data-toggle-user-id]');
    if (toggleUserBtn) {
      handleToggleUserActive(toggleUserBtn.dataset.toggleUserId);
    }
  });

  editLogForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    editLogError.hidden = true;

    if (readOnlyPreview) {
      editLogError.textContent = 'Configure Firebase credentials in .env and run `node scripts/generate-env.mjs` to save adjustments.';
      editLogError.hidden = false;
      return;
    }

    const reason = editReason.value.trim();
    if (!reason) {
      editLogError.textContent = 'An audit edit reason is required whenever closing or editing a session.';
      editLogError.hidden = false;
      editReason.focus();
      return;
    }

    let checkInISO;
    let checkOutISO;
    try {
      checkInISO = cairoWallClockToISO(editCheckInDate.value, editCheckInTime.value);
      checkOutISO = cairoWallClockToISO(editCheckOutDate.value, editCheckOutTime.value);
    } catch (err) {
      editLogError.textContent = err.message;
      editLogError.hidden = false;
      return;
    }

    if (Date.parse(checkOutISO) <= Date.parse(checkInISO)) {
      editLogError.textContent = 'Check-Out timestamp must be strictly later than Check-In timestamp (Africa/Cairo).';
      editLogError.hidden = false;
      return;
    }

    const durationMinutes = calculateDurationMinutes(checkInISO, checkOutISO);
    const dateKey = getCairoDateKey(checkInISO);

    editLogSubmitBtn.disabled = true;
    editLogSubmitBtn.textContent = 'Saving...';

    try {
      await updateDoc(doc(db, 'attendance_logs', editLogIdInput.value), {
        date: dateKey,
        checkIn: checkInISO,
        checkOut: checkOutISO,
        durationMinutes,
        workMode: normalizeWorkMode(editWorkMode.value),
        notes: editNotes.value.trim(),
        status: 'adjusted',
        editedBy: `${currentUser.name || currentUser.email} (${currentUser.email})`,
        editReason: reason,
        editedAt: formatCairoISO(),
        serverEditedAt: serverTimestamp(),
      });
      closeModal('editLogModal');
      showToast('Attendance record updated with audit documentation.');
    } catch (err) {
      console.error('Failed to adjust attendance log:', err);
      editLogError.textContent = 'Failed to save adjustment. Verify your permissions and try again.';
      editLogError.hidden = false;
    } finally {
      editLogSubmitBtn.disabled = false;
      editLogSubmitBtn.textContent = 'Save Audited Adjustment';
    }
  });

  /* ========================================================================
     CSV Export Handlers (Flat Session Logs + Per-Member Summary)
     ======================================================================== */
  exportLogsCsvBtn?.addEventListener('click', () => {
    const filtered = getFilteredLogs();
    if (filtered.length === 0) {
      showToast('No attendance sessions match your current filters to export.', true);
      return;
    }
    const csv = buildSessionLogsCsv(filtered);
    const filename = `digi-attendance-logs-${getCairoDateKey()}.csv`;
    downloadCsvFile(csv, filename);
    showToast(`Exported ${filtered.length} session record${filtered.length === 1 ? '' : 's'} to CSV.`);
  });

  exportSummaryCsvBtn?.addEventListener('click', () => {
    const filtered = getFilteredLogs();
    const managedUsers = getManagedUsers();
    const selectedMemberId = filterMember.value;
    const targetUsers = selectedMemberId
      ? managedUsers.filter((u) => u.uid === selectedMemberId)
      : managedUsers.filter((u) => u.isActive === true);

    const summaries = computeMemberSummaries(filtered, targetUsers, { includeAllUsers: true });
    if (summaries.length === 0) {
      showToast('No team members match your current filters to summarize.', true);
      return;
    }
    const csv = buildMemberSummaryCsv(summaries, getActivePeriodLabel());
    const filename = `digi-attendance-summary-${getCairoDateKey()}.csv`;
    downloadCsvFile(csv, filename);
    showToast(`Exported summary for ${summaries.length} team member${summaries.length === 1 ? '' : 's'}.`);
  });

  /* ========================================================================
     Admin User Management (Secondary Firebase App for Spark Plan)
     ======================================================================== */
  const addUserForm = document.getElementById('addUserForm');
  const addUserError = document.getElementById('addUserError');
  const addUserSubmitBtn = document.getElementById('addUserSubmitBtn');

  openAddUserModalBtn?.addEventListener('click', () => {
    addUserForm.reset();
    addUserError.hidden = true;
    document.getElementById('newUserSendReset').checked = true;
    openModal('addUserModal');
  });

  addUserForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    addUserError.hidden = true;

    if (readOnlyPreview) {
      addUserError.textContent = 'Configure Firebase credentials in .env and run `node scripts/generate-env.mjs` to create accounts.';
      addUserError.hidden = false;
      return;
    }

    const name = document.getElementById('newUserName').value.trim();
    const email = document.getElementById('newUserEmail').value.trim().toLowerCase();
    const role = document.getElementById('newUserRole').value;
    const password = document.getElementById('newUserPassword').value;
    const shouldSendReset = document.getElementById('newUserSendReset').checked;

    if (!name || !email || password.length < 6) {
      addUserError.textContent = 'Please provide a full name, valid email address, and a password of at least 6 characters.';
      addUserError.hidden = false;
      return;
    }

    addUserSubmitBtn.disabled = true;
    addUserSubmitBtn.textContent = 'Creating...';

    try {
      const secondaryAuth = await getSecondaryAuth();
      const credential = await createUserWithEmailAndPassword(secondaryAuth, email, password);
      const newUid = credential.user.uid;

      await setDoc(doc(db, 'users', newUid), {
        name,
        email,
        role,
        isActive: true,
        createdAt: formatCairoISO(),
      });

      if (shouldSendReset) {
        await sendPasswordResetEmail(secondaryAuth, email).catch(() => {
          // Non-blocking if email delivery is throttled
        });
      }

      await signOut(secondaryAuth);
      closeModal('addUserModal');
      showToast(`Created account for ${name} (${formatRoleLabel(role)}).`);
    } catch (err) {
      console.error('Create user failed:', err);
      addUserError.textContent = mapAuthError(err);
      addUserError.hidden = false;
    } finally {
      addUserSubmitBtn.disabled = false;
      addUserSubmitBtn.textContent = 'Create Account';
    }
  });

  const editUserForm = document.getElementById('editUserForm');
  const editUserError = document.getElementById('editUserError');
  const editUserSubmitBtn = document.getElementById('editUserSubmitBtn');

  function openEditUserModal(uid) {
    const user = allUsers.find((u) => u.uid === uid);
    if (!user) return;
    editUserError.hidden = true;
    document.getElementById('editUserId').value = user.uid;
    document.getElementById('editUserEmail').value = user.email || '';
    document.getElementById('editUserName').value = user.name || '';
    document.getElementById('editUserRole').value = user.role || 'member';
    openModal('editUserModal');
  }

  editUserForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    editUserError.hidden = true;

    if (readOnlyPreview) {
      editUserError.textContent = 'Configure Firebase credentials to edit user profiles.';
      editUserError.hidden = false;
      return;
    }

    const uid = document.getElementById('editUserId').value;
    const name = document.getElementById('editUserName').value.trim();
    const role = document.getElementById('editUserRole').value;

    if (!name) {
      editUserError.textContent = 'Full name is required.';
      editUserError.hidden = false;
      return;
    }

    editUserSubmitBtn.disabled = true;
    editUserSubmitBtn.textContent = 'Saving...';

    try {
      await updateDoc(doc(db, 'users', uid), { name, role });
      closeModal('editUserModal');
      showToast('Team member profile updated.');
    } catch (err) {
      console.error('Update user failed:', err);
      editUserError.textContent = 'Could not update user profile. Verify admin permissions.';
      editUserError.hidden = false;
    } finally {
      editUserSubmitBtn.disabled = false;
      editUserSubmitBtn.textContent = 'Save Changes';
    }
  });

  async function handleToggleUserActive(uid) {
    if (readOnlyPreview) {
      showToast('Configure Firebase credentials to change account status.', true);
      return;
    }
    if (currentUser && uid === currentUser.uid) {
      showToast('You cannot deactivate your own active Admin account.', true);
      return;
    }
    const target = allUsers.find((u) => u.uid === uid);
    if (!target) return;

    const nextState = !(target.isActive === true);
    const actionLabel = nextState ? 'reactivate' : 'deactivate';
    const confirmed = window.confirm(
      `Are you sure you want to ${actionLabel} ${target.name || target.email}? Historical attendance logs will remain preserved.`
    );
    if (!confirmed) return;

    try {
      await updateDoc(doc(db, 'users', uid), { isActive: nextState });
      showToast(`${target.name || target.email} has been ${nextState ? 'reactivated' : 'deactivated'}.`);
    } catch (err) {
      console.error('Toggle active failed:', err);
      showToast('Could not update account status. Verify admin permissions.', true);
    }
  }

  // Filter listeners
  rosterSearch?.addEventListener('input', renderOverview);
  rosterStatusFilter?.addEventListener('change', renderOverview);

  [filterMember, filterPeriodMode, filterMonth, filterStart, filterEnd, filterStatus, filterWorkMode].forEach((el) => {
    el?.addEventListener('change', () => {
      syncLogsFilterVisibility();
      renderLogsTable();
    });
  });

  filterResetBtn?.addEventListener('click', () => {
    filterMember.value = '';
    filterPeriodMode.value = 'month';
    filterMonth.value = getCairoMonthKey();
    filterStart.value = getCairoDateKey();
    filterEnd.value = getCairoDateKey();
    filterStatus.value = '';
    filterWorkMode.value = '';
    syncLogsFilterVisibility();
    renderLogsTable();
  });

  // Periodic refresh of live elapsed times on Overview & Logs tables
  setInterval(() => {
    if (allLogs.some((l) => l.status === 'open')) {
      renderOverview();
      renderLogsTable();
    }
  }, 30000);

  // Auth & Realtime Firestore Subscriptions
  requireAuth({
    allowedRoles: ['manager', 'admin'],
    onUnconfigured() {
      readOnlyPreview = true;
      currentUser = { uid: 'preview-admin', name: 'Setup Preview', email: '', role: 'admin' };
      if (configBanner) configBanner.hidden = false;
      if (loadingEl) loadingEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      if (usersTabBtn) usersTabBtn.hidden = false;
      setTopbarUser(currentUser);
      syncLogsFilterVisibility();
      renderOverview();
      renderLogsTable();
      renderUsersTable();
      mountPersonalAttendance(
        document.getElementById('personalAttendanceRoot'),
        currentUser,
        { readOnlyPreview: true }
      );
    },
    onReady({ profile }) {
      readOnlyPreview = false;
      currentUser = profile;
      if (loadingEl) loadingEl.hidden = true;
      if (contentEl) contentEl.hidden = false;
      setTopbarUser(profile);

      // Reveal User Management tab strictly for Admin role
      if (usersTabBtn) {
        usersTabBtn.hidden = profile.role !== 'admin';
      }

      syncLogsFilterVisibility();
      mountPersonalAttendance(
        document.getElementById('personalAttendanceRoot'),
        profile,
        { readOnlyPreview: false }
      );

      // Real-time users subscription
      onSnapshot(
        collection(db, 'users'),
        (snap) => {
          allUsers = snap.docs.map((d) => ({ id: d.id, uid: d.id, ...d.data() }));
          populateMemberFilterDropdown();
          renderOverview();
          renderLogsTable();
          renderUsersTable();
        },
        (err) => {
          console.error('Users listener error:', err);
          showToast('Failed to load team directory. Check Firestore security rules.', true);
        }
      );

      // Real-time attendance_logs subscription
      const allLogsQuery = query(collection(db, 'attendance_logs'), orderBy('checkIn', 'desc'));
      onSnapshot(
        allLogsQuery,
        (snap) => {
          allLogs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderOverview();
          renderLogsTable();
        },
        (err) => {
          console.error('Attendance logs listener error:', err);
          showToast('Failed to load attendance logs. Check Firestore indexes/rules.', true);
        }
      );
    },
  });
}

/* ==========================================================================
   Page Router
   ========================================================================== */
const page = document.body?.dataset?.page;
if (page === 'dashboard') {
  initMemberDashboard();
} else if (page === 'manager') {
  initManagerDashboard();
}
