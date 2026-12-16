/**
 * firebase-config.js
 * Firebase v11 Modular ES SDK initialization (Auth + Firestore with Offline Persistence).
 * Credentials are loaded from the gitignored `./env.js` file generated from `.env`
 * via `node scripts/generate-env.mjs` (or from GitHub Actions Secrets on deployment).
 */

import {
  getApps,
  initializeApp,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';

import {
  EmailAuthProvider,
  browserLocalPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  inMemoryPersistence,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  setPersistence,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';

import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  orderBy,
  persistentLocalCache,
  persistentMultipleTabManager,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';

// ============================================================================
// FIREBASE CONFIGURATION (loaded from gitignored ./env.js generated from .env)
// ============================================================================
let firebaseConfig = {
  apiKey: '',
  authDomain: '',
  projectId: '',
  storageBucket: '',
  messagingSenderId: '',
  appId: '',
  measurementId: '',
};

try {
  const envModule = await import('./env.js');
  if (envModule?.firebaseEnv && typeof envModule.firebaseEnv === 'object') {
    firebaseConfig = { ...firebaseConfig, ...envModule.firebaseEnv };
  }
} catch {
  // JAVASCRIPT/env.js has not been generated yet.
  // Run `node scripts/generate-env.mjs` after creating `.env` from `.env.example`.
}

/**
 * Checks whether real Firebase credentials have been provided.
 * @returns {boolean}
 */
export function isFirebaseConfigured() {
  return Boolean(
    firebaseConfig.apiKey &&
      firebaseConfig.projectId &&
      !String(firebaseConfig.apiKey).startsWith('YOUR_') &&
      !String(firebaseConfig.projectId).startsWith('YOUR_')
  );
}

let app = null;
let auth = null;
let db = null;

if (isFirebaseConfigured()) {
  app = initializeApp(firebaseConfig);
  auth = getAuth(app);

  // Persist browser login session (SRS 3.1)
  setPersistence(auth, browserLocalPersistence).catch(() => {
    // Fallback silently to default Firebase Auth persistence if restricted
  });

  // Enable Firestore Offline Persistence for weak/intermittent connections (SRS 7)
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch {
    db = getFirestore(app);
  }
}

/**
 * Lazily returns an isolated secondary Firebase Auth instance used by Admins
 * to create new member Auth accounts without signing out the active Admin.
 */
export async function getSecondaryAuth() {
  if (!isFirebaseConfigured()) {
    throw new Error('Firebase is not configured yet.');
  }
  const SECONDARY_APP_NAME = 'digi-attendance-user-creator';
  const existing = getApps().find((item) => item.name === SECONDARY_APP_NAME);
  const secondaryApp = existing || initializeApp(firebaseConfig, SECONDARY_APP_NAME);
  const secondaryAuth = getAuth(secondaryApp);
  await setPersistence(secondaryAuth, inMemoryPersistence);
  return secondaryAuth;
}

export {
  app,
  auth,
  db,
  // Auth exports
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
  // Firestore exports
  addDoc,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
};
