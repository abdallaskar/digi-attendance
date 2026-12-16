# Digi Attendance System

A pure frontend (**HTML5, CSS3, Vanilla JS ES Modules**) attendance tracking web application for the academic team, built with the **EV Silver** design system (`design.md`), standardized strictly to **Cairo time (`Africa/Cairo`)**, available **7 days a week (Saturday–Friday)** for **On-site (Offline)** and **Online** sessions, and ready for free hosting on **GitHub Pages** with **Firebase Authentication** and **Cloud Firestore** (Spark Plan).

## Project Structure

```text
├── index.html                  # Sign-In & Password Reset entry point
├── HTML/
│   ├── dashboard.html          # Academic Supervisor & Head of Track workspace (6 monthly cards, Check-In/Out, history)
│   └── manager.html            # NanoDegree Academic Director & Admin dashboard (Dashboard, Live Team, My Attendance, Users)
├── CSS/
│   ├── theme.css               # EV Silver tokens (#0A0F16, #6C7788, #0096FF, #EEF1F4, #FFFFFF, Outfit)
│   └── main.css                # Global LTR responsive layout, tables, modals
├── JAVASCRIPT/
│   ├── firebase-config.js      # Firebase v11 Modular SDK config + offline persistence + secondary creator app
│   ├── time-utils.js           # Pure Africa/Cairo timezone engine (DST-safe UTC+2/UTC+3)
│   ├── reporting-utils.js      # Pure filters, totals, work-mode breakdown & UTF-8 BOM CSV builders
│   ├── auth.js                 # Sign-in, password reset, active-account guard, role routing
│   └── app.js                  # Member & Manager/Admin application controllers
├── firestore.rules             # Server-side RBAC Firestore Security Rules
├── firestore.indexes.json      # Composite Firestore query indexes
└── tests/                      # Zero-dependency Node.js unit tests (node --test)
```

## Phase 2: Connecting Your Firebase Project

1. Create a Firebase project in the [Firebase Console](https://console.firebase.google.com/) (Spark free tier).
2. Enable **Authentication → Sign-in method → Email/Password**.
3. Create a **Cloud Firestore** database.
4. Register a **Web App** in Project Settings, copy `.env.example` to `.env` (gitignored), fill in your Firebase values, and generate the local config module:
   ```bash
   node scripts/generate-env.mjs
   ```
   For **GitHub Pages**, go to **Settings → Pages → Source: GitHub Actions** and add the 7 `FIREBASE_*` variables under **Settings → Secrets and variables → Actions**; `.github/workflows/deploy-pages.yml` automatically generates `JAVASCRIPT/env.js` at deploy time without committing secrets.
5. Deploy `firestore.rules` and `firestore.indexes.json` (via Firebase CLI `firebase deploy --only firestore` or by pasting `firestore.rules` into **Firestore → Rules** and creating the `(userId ASC, checkIn DESC)` index).
6. Bootstrap your first **Admin** account:
   - Create an Email/Password user in **Firebase Authentication → Users** and copy their `UID`.
   - In **Firestore → `users`**, create a document with Document ID = that `UID`:
     ```json
     {
       "name": "System Admin",
       "email": "admin@institution.edu",
       "role": "admin",
       "isActive": true,
       "createdAt": "2026-12-15T09:00:00+02:00"
     }
     ```
7. Sign in through `index.html` — you will be redirected to `HTML/manager.html`, where you can create the NanoDegree Academic Director (`manager`), Heads of Track (`track_head`), and Academic Supervisors (`member`) directly from the **User Management** tab.

## Running Automated Unit Tests

```bash
node --test tests/time-utils.test.mjs tests/reporting-utils.test.mjs
```

## Local Preview

```bash
python -m http.server 8080
```

Then open `http://localhost:8080` in your browser.
