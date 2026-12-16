# Software Requirements Specification (SRS): Attendance Tracking System

## 1. System Overview & Scope

This document defines the functional, technical, and design requirements for a lightweight, fast web application for logging and tracking attendance for the academic team. The project relies on a pure frontend architecture using HTML5, CSS3, and Vanilla JavaScript (ES Modules) without requiring a traditional backend server. It is hosted for free on GitHub Pages and connects directly to Firebase (specifically Cloud Firestore and Firebase Authentication) to ensure real-time data synchronization across all devices and maintain a historical log accessible to both users and management. All stored timestamps, duration calculations, and exported reports are standardized to Cairo time (`Africa/Cairo` - UTC+2 / UTC+3), with attendance available **7 days a week starting on Saturday (`Sat–Fri`)**. The entire User Interface (UI), including all screens, navigation, notifications, and report headers, is built in **English** using a Left-to-Right (LTR) layout.

## 2. User Roles & Permissions

The system uses four roles enforced at both the UI level and the database security rules level (Role-Based Access Control - RBAC):

| Role | Attendance Logging | View History | Edit Records | User Management & Reporting |
| :--- | :--- | :--- | :--- | :--- |
| **Academic Supervisor (`member`)** | Logs personal check-in and check-out only | Views personal logs and 6 monthly summary cards only | Cannot edit records after they are closed | Not available |
| **Head of Track (`track_head`)** | Same permissions as Academic Supervisor (dedicated **Head of Track** workspace header & role label) | Views personal logs and 6 monthly summary cards only | Cannot edit records after they are closed | Not available |
| **NanoDegree Academic Director (Dr. Rania - `manager`)** | Optional as needed (via `My Attendance` tab) | Views all team logs in real time | Can review, close, and edit sessions with a mandatory recorded audit reason | Exports hour reports (Session Logs CSV & Member Summary CSV) and monitors daily attendance |
| **Administration (`admin`)** | Optional as needed (via `My Attendance` tab) | Views all logs and aggregated reports | Full permission to review, close, and edit records with mandatory audit documentation | Adds, edits, and deactivates accounts and assigns roles (`member`, `track_head`, `manager`, `admin`) |

## 3. Functional Requirements

### 3.1 Authentication & Account Management
- Clean, minimal Sign-In screen (`index.html`) displaying **Sign in to continue** with email/password inputs, a **Forgot password?** reset modal, and no top Cairo clock widget.
- Sign in using email and password via Firebase Authentication with persistent browser sessions, a clear **Logout** button, and an in-app **Change Password** modal (requiring current-password re-authentication) available to all Academic Supervisors, Heads of Track, NanoDegree Academic Directors, and Admins.
- Automatically redirect authenticated active users after login to their role's dashboard (`member` & `track_head` → `HTML/dashboard.html`; `manager` & `admin` → `HTML/manager.html`).
- Deactivated accounts (`isActive: false`) are blocked from signing in and immediately signed out without deleting their historical attendance records.
- Provide zero-backend account provisioning for Admins (via an isolated secondary Firebase App instance so the Admin remains signed in while creating new accounts).

### 3.2 Attendance Logging & Timezone Policy
- Standardize stored timestamps, `date` keys (`YYYY-MM-DD`), duration math, and exported reports strictly to Cairo time (`Africa/Cairo` — UTC+2 in winter and UTC+3 in summer), regardless of the user's device timezone. The top navigation bar and login page omit the Cairo clock pill to keep navigation clean.
- Provide a primary **Check In** button that starts a new work session and records the timestamp in ISO 8601 format with the `Africa/Cairo` offset (e.g., `2026-12-15T09:00:00+02:00`), while saving `serverTimestamp` as an audit reference.
- Provide a **Check Out** button that closes the currently open session using the same `Africa/Cairo` timestamp format and automatically calculates `durationMinutes`.
- Allow selecting between two work modes upon check-in: **On-site (Offline)** (`On-site`, strictly live Check-In/Check-Out now) and **Online** (`Online`, supporting both **Check In / Check Out Now** and a **Past Date & Time** picker in `Africa/Cairo` to log retroactive Online Check-In and Check-Out sessions, rejecting future timestamps), plus an optional brief note.
- Capture the user's live GPS location (`latitude`, `longitude`, accuracy in meters, `capturedAt` in `Africa/Cairo`, and a Google Maps link) at the exact moment of **Check-In** (for both **On-site (Offline)** and **Online** sessions) and live **Check-Out**, recording status (`captured`, `denied`, `timeout`, or `unavailable`) and displaying clickable **View Map** links in Personal History, Live Team Overview, Attendance Logs, and CSV exports.
- Strictly prevent starting a new Check-In while an open session already exists (enforced during initial load, in UI state, and via a Firestore pre-check before creating a new log). Once the open session is checked out and closed, the user can immediately open a new session.
- Enforce a **16-hour stale session guard**: self check-out works normally up to 16 hours (supporting overnight shifts); sessions left open `>= 16 hours` lock self check-out and new check-ins with an alert directing the user to Dr. Rania or an Admin to adjust/close the record.

### 3.3 Flexible Hours Calculation Rules
- **No fixed shift schedules & 7-day availability:** Attendance is available all **7 days of the week**, with the weekly calendar starting on **Saturday (`Sat–Fri`)**. Actual hours are calculated from elapsed check-in to check-out time in `Africa/Cairo`.
- **Multiple sessions per day:** A user can log multiple sessions within the same day (opening a new session after closing the previous one), and the system sums all approved session durations.
- **Overnight shifts:** Sessions crossing Cairo midnight calculate exact elapsed minutes and are attributed to the session's start `date`.
- **Incomplete sessions:** Any session in `open` status is excluded from approved hour and day totals until closed or adjusted.
- **Work mode breakdown:** Display approved totals broken down across **On-site (Offline)** and **Online**.

### 3.4 Dashboard, History & Reporting
- **Academic Supervisor & Head of Track Dashboard (`HTML/dashboard.html`):**
  - Displays **6 Monthly Summary Cards in a single row** at the top of the page (above the Check-In card) showing totals for the current Cairo month name:
    1. **Offline Days** (distinct days with approved `On-site` sessions in the current month)
    2. **Offline Hours** (total approved `On-site` hours in the current month)
    3. **Online Days** (distinct days with approved `Online` sessions in the current month)
    4. **Online Hours** (total approved `Online` hours in the current month)
    5. **Total Days** (sum of Offline Days + Online Days in the current month)
    6. **Total Hours** (sum of Offline Hours + Online Hours in the current month)
  - Displays the Check-In / Check-Out hero panel and a personal history table filterable by Month, Custom Date Range, or Work Mode (no Weekly Attendance Strip or Hours by Work Mode cards on the personal view).
- **Real-time Management Dashboard (`HTML/manager.html`):**
  - Tabbed workspace for Dr. Rania (`manager`) and Admins (`admin`), ordered as:
    1. **Dashboard** *(default first tab)*: Displays filter controls, 4 executive KPI cards (Total Days, Total Hours, Active Team Roster, Approved Sessions), **2 interactive charts** (a stacked Offline/Online **Team Breakdown by Member** bar chart with `Hours`/`Days` toggle and click-to-filter, plus an interactive **Offline vs. Online Share** donut / **Daily Approved Hours Trend** chart with hover tooltips), a clean **Member Attendance Summary** table (`Member`, `Offline Days`, `Offline Hours`, `Online Days`, `Online Hours`, `Total Days`, `Total Hours` — excluding `admin`), a read-only **Attendance Logs** audit table, and Excel-compatible UTF-8 BOM CSV exports (**Session Logs CSV** and **Summary by Member CSV**).
    2. **Live Team Overview**: Displays 4 live KPI cards (**Currently Checked In**, **Checked Out**, **Total Team Days** with Offline/Online breakdown, and **Total Team Hours** with Offline/Online breakdown) and **only** non-admin members and Track Heads who currently have an active `open` session right now; each live card includes their current session details, **Total / Offline / Online monthly days & hours**, and a quick **Close / Adjust Session** button.
    3. **My Attendance**: Optional personal check-in/out workspace (same 6 monthly summary cards and history view).
    4. **User Management** *(Admin role only)*: Add, edit, and deactivate/reactivate user accounts (`member`, `track_head`, `manager`, `admin`).

## 4. Firebase Firestore Data Structure

The system relies on two primary collections in Cloud Firestore, storing all dates and timestamps in a standardized `Africa/Cairo` format:

### `users` Collection
Each document represents a user identified by their Firebase Auth `uid` and contains:
- `name`: Full name of the team member.
- `email`: Email address used for login.
- `role`: User role (`member`, `track_head`, `manager`, or `admin`).
- `isActive`: Account status (`true` for active, `false` for deactivated).
- `createdAt`: Account creation timestamp in ISO 8601 format (`Africa/Cairo`).

### `attendance_logs` Collection
Each document represents a single work session and contains:
- `userId`: ID of the user who owns the session.
- `userName`: Name of the user for faster rendering in the dashboard.
- `timezone`: Fixed standardized timezone value (`"Africa/Cairo"`).
- `date`: Session start date in `Africa/Cairo` time (`YYYY-MM-DD`).
- `checkIn`: Check-in timestamp in ISO 8601 format including the Cairo offset (e.g., `2026-12-15T09:00:00+02:00`).
- `checkOut`: Check-out timestamp in the same format (or `null` if the session is still open).
- `serverCheckIn` & `serverCheckOut`: Firebase `serverTimestamp` audit fields used to verify timestamp integrity when needed.
- `durationMinutes`: Calculated session duration in minutes.
- `workMode`: Work mode (`On-site` for Offline, or `Online`).
- `notes`: Optional notes entered by the member.
- `status`: Record status (`open`, `completed`, or `adjusted`).
- `checkInLocation` & `checkInLocationStatus`: Captured GPS location object (`{ lat, lng, accuracyMeters, capturedAt, mapUrl }`) or `null`, plus capture status (`captured`, `denied`, `timeout`, `unavailable`).
- `checkOutLocation` & `checkOutLocationStatus`: Captured GPS location object at live Check-Out (or `null`).
- `editedBy` & `editReason`: Automatically recorded when Dr. Rania or an Admin edits or closes a session.

## 5. Design System & Visual Identity

Use the **EV Silver Design System** defined in `design.md` (strict 5-color palette: Primary `#0A0F16`, Secondary `#6C7788`, Tertiary Voltage Blue `#0096FF`, Neutral Liquid Silver `#EEF1F4`, Surface `#FFFFFF`, `Outfit` typography with light `300` headlines & `0.18em` tracked labels, flat `4px / 8px / 14px` corners, zero gradients, and strict single-accent discipline).

## 6. Project Folder Structure

The project is organized cleanly to support direct deployment on GitHub Pages:

- `index.html` (root): Login page and system entry point.
- `manifest.webmanifest`, `sw.js`, `browserconfig.xml`, & `icons/` (`android/`, `ios/`, `windows/`): Full Progressive Web App (PWA) installability, offline app-shell caching, favicons, Apple Touch icons, and Windows tile metadata.
- `HTML/`: Internal pages — `dashboard.html` (Academic Supervisor & Head of Track view) and `manager.html` (NanoDegree Academic Director and Admin dashboard).
- `CSS/`: Contains `theme.css` (EV Silver CSS variables, Outfit typography, and flat component primitives) and `main.css` (global LTR layout styles and responsive grids).
- `JAVASCRIPT/`: Contains `firebase-config.js` (Firebase v11 Modular SDK initialization, offline cache, and secondary Admin creator app), `time-utils.js` (standardized `Africa/Cairo` formatting, Saturday–Friday week bounds, and duration math), `reporting-utils.js` (filtering, monthly Offline/Online day & hour summaries, and UTF-8 BOM CSV builders), `auth.js` (login, password reset, active-account check, and role-based routing), and `app.js` (attendance logging, management dashboard, audited edits, and Admin user management).
- `firestore.rules` & `firestore.indexes.json`: Server-side RBAC security rules and composite indexes.

## 7. Non-Functional Requirements

- **English User Interface & LTR Layout:** All UI copy, navigation menus, form inputs, buttons, tooltips, alerts, and exported report headers must be written in clear, consistent English with a standard Left-to-Right (LTR) direction.
- **Timezone Consistency:** All storage, calculation, and export operations must strictly use `Africa/Cairo` (automatically handling daylight saving time via `Intl.DateTimeFormat` with `timeZone: 'Africa/Cairo'`) so user device timezone differences never affect data accuracy.
- **Security & Access Control:** Enforce Firestore Security Rules at the server level so `member` and `track_head` users can only read, create, and close their own open records (and never edit closed records), while `manager` and `admin` users have read and audited-edit access to all records, and only `admin` users can create or manage accounts.
- **Offline Resilience & PWA Installability:** Enable Firestore Offline Persistence (`persistentLocalCache`) alongside a PWA Service Worker (`sw.js`) and Web App Manifest (`manifest.webmanifest`) so users can install the app on Android, iOS, and Windows and remain resilient on weak connections.
- **Responsiveness & Usability:** Responsive design that works seamlessly across smartphones and desktop browsers with zero horizontal page overflow.
- **Cost & Hosting:** Operate entirely within the free tiers of GitHub Pages and Firebase (Spark Plan).
