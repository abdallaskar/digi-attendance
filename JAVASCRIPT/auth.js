/**
 * auth.js
 * Handles Firebase Authentication, password reset, account-active enforcement,
 * role-based routing (member -> dashboard.html, manager/admin -> manager.html), and logout.
 */

import {
  EmailAuthProvider,
  auth,
  db,
  doc,
  getDoc,
  isFirebaseConfigured,
  onAuthStateChanged,
  onSnapshot,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signOut,
  updatePassword,
} from './firebase-config.js';

/**
 * Maps Firebase Auth error codes to concise, user-friendly English messages.
 * @param {unknown} error
 * @returns {string}
 */
export function mapAuthError(error) {
  const code = error?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/user-not-found':
    case 'auth/wrong-password':
      return 'Invalid email address or password. Please check your credentials and try again.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled. Please contact an administrator.';
    case 'auth/too-many-requests':
      return 'Too many failed sign-in attempts. Please wait a few minutes or reset your password.';
    case 'auth/network-request-failed':
      return 'Network connection error. Please check your internet connection and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email address already exists.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    default:
      return error?.message || 'An unexpected authentication error occurred. Please try again.';
  }
}

/**
 * Computes role destination path relative to either root (index.html) or HTML/ pages.
 * @param {string} role
 * @param {boolean} fromRoot
 */
export function getRoleLandingPath(role, fromRoot = false) {
  const isManagerial = role === 'manager' || role === 'admin';
  if (fromRoot) {
    return isManagerial ? './HTML/manager.html' : './HTML/dashboard.html';
  }
  return isManagerial ? './manager.html' : './dashboard.html';
}

/**
 * Loads the Firestore profile for a given Firebase Auth UID.
 * @param {string} uid
 */
export async function fetchUserProfile(uid) {
  const snap = await getDoc(doc(db, 'users', uid));
  if (!snap.exists()) {
    return null;
  }
  return { id: snap.id, uid: snap.id, ...snap.data() };
}

/**
 * Guard used by internal pages (HTML/dashboard.html and HTML/manager.html).
 * Verifies active session, live isActive status, and role permissions.
 */
export function requireAuth({ allowedRoles = [], onReady, onUnconfigured }) {
  const logoutBtn = document.getElementById('logoutBtn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', async () => {
      if (auth) {
        await signOut(auth);
      }
      window.location.href = '../index.html';
    });
  }

  if (!isFirebaseConfigured()) {
    if (typeof onUnconfigured === 'function') {
      onUnconfigured();
    }
    return;
  }

  let profileUnsub = null;
  let initialized = false;

  onAuthStateChanged(auth, (firebaseUser) => {
    if (profileUnsub) {
      profileUnsub();
      profileUnsub = null;
    }

    if (!firebaseUser) {
      window.location.replace('../index.html');
      return;
    }

    const userRef = doc(db, 'users', firebaseUser.uid);
    profileUnsub = onSnapshot(
      userRef,
      async (snap) => {
        if (!snap.exists()) {
          await signOut(auth);
          window.location.replace('../index.html?error=missing_profile');
          return;
        }

        const profile = { id: snap.id, uid: snap.id, ...snap.data() };

        if (profile.isActive !== true) {
          await signOut(auth);
          window.location.replace('../index.html?error=deactivated');
          return;
        }

        if (allowedRoles.length > 0 && !allowedRoles.includes(profile.role)) {
          window.location.replace(getRoleLandingPath(profile.role, false));
          return;
        }

        if (!initialized) {
          initialized = true;
          if (typeof onReady === 'function') {
            onReady({ firebaseUser, profile });
          }
        } else {
          // Reflect live profile updates (e.g., name/role change)
          const nameEl = document.getElementById('topbarUserName');
          const roleEl = document.getElementById('topbarUserRole');
          if (nameEl) nameEl.textContent = profile.name || profile.email;
          if (roleEl) roleEl.textContent = formatRoleLabel(profile.role);
        }
      },
      (err) => {
        console.error('Failed to observe user profile:', err);
      }
    );
  });
}

/**
 * Formats internal role codes for display badges.
 * @param {string} role
 */
export function formatRoleLabel(role) {
  if (role === 'admin') return 'Admin';
  if (role === 'manager') return 'NanoDegree Academic Director';
  if (role === 'track_head') return 'Head of Track';
  return 'Academic Supervisor';
}

/**
 * Wires the in-app "Change Password" modal on dashboard.html and manager.html
 * for Team Members, Track Heads, Managers, and Admins using Firebase re-authentication.
 */
export function initChangePasswordModal({ onSuccess } = {}) {
  const openBtn = document.getElementById('openChangePasswordBtn');
  const modal = document.getElementById('changePasswordModal');
  const form = document.getElementById('changePasswordForm');
  const currentInput = document.getElementById('currentPasswordInput');
  const newInput = document.getElementById('newPasswordInput');
  const confirmInput = document.getElementById('confirmPasswordInput');
  const errorBox = document.getElementById('changePasswordError');
  const submitBtn = document.getElementById('changePasswordSubmitBtn');

  if (!openBtn || !modal || !form) return;

  function showError(msg) {
    if (!errorBox) return;
    errorBox.textContent = msg;
    errorBox.hidden = false;
  }

  function clearError() {
    if (!errorBox) return;
    errorBox.textContent = '';
    errorBox.hidden = true;
  }

  function openModal() {
    form.reset();
    clearError();
    modal.hidden = false;
    currentInput?.focus();
  }

  function closeModal() {
    modal.hidden = true;
    form.reset();
    clearError();
  }

  openBtn.addEventListener('click', openModal);
  modal.querySelectorAll('[data-close-password-modal]').forEach((btn) => {
    btn.addEventListener('click', closeModal);
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !modal.hidden) {
      closeModal();
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearError();

    if (!isFirebaseConfigured() || !auth?.currentUser) {
      showError('You must be signed in with a live Firebase account to change your password.');
      return;
    }

    const currentPassword = currentInput.value;
    const newPassword = newInput.value;
    const confirmPassword = confirmInput.value;

    if (!currentPassword || !newPassword || !confirmPassword) {
      showError('Please fill in your current password, new password, and confirmation.');
      return;
    }

    if (newPassword.length < 6) {
      showError('New password must be at least 6 characters long.');
      newInput.focus();
      return;
    }

    if (newPassword !== confirmPassword) {
      showError('New password and confirmation do not match.');
      confirmInput.focus();
      return;
    }

    if (newPassword === currentPassword) {
      showError('New password must be different from your current password.');
      newInput.focus();
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Updating...';

    try {
      const user = auth.currentUser;
      const credential = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, credential);
      await updatePassword(user, newPassword);
      closeModal();
      if (typeof onSuccess === 'function') {
        onSuccess('Password updated successfully.');
      }
    } catch (err) {
      console.error('Change password failed:', err);
      const code = err?.code || '';
      if (code === 'auth/invalid-credential' || code === 'auth/wrong-password') {
        showError('Your current password is incorrect. Please try again.');
      } else {
        showError(mapAuthError(err));
      }
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Update Password';
    }
  });
}

/* ==========================================================================
   Login Page Initialization (index.html)
   ========================================================================== */
function initLoginPage() {
  if (document.body?.dataset?.page !== 'login') return;

  const loginForm = document.getElementById('loginForm');
  const emailInput = document.getElementById('loginEmail');
  const passwordInput = document.getElementById('loginPassword');
  const loginSubmitBtn = document.getElementById('loginSubmitBtn');
  const loginErrorBox = document.getElementById('loginErrorBox');
  const configBanner = document.getElementById('firebaseConfigBanner');

  // Password Reset Modal controls
  const openResetBtn = document.getElementById('openResetModalBtn');
  const resetModal = document.getElementById('resetPasswordModal');
  const closeResetBtns = document.querySelectorAll('[data-close-reset-modal]');
  const resetForm = document.getElementById('resetPasswordForm');
  const resetEmailInput = document.getElementById('resetEmail');
  const resetFeedback = document.getElementById('resetFeedback');
  const resetSubmitBtn = document.getElementById('resetSubmitBtn');

  function showLoginError(message) {
    if (!loginErrorBox) return;
    loginErrorBox.textContent = message;
    loginErrorBox.hidden = false;
  }

  function clearLoginError() {
    if (!loginErrorBox) return;
    loginErrorBox.textContent = '';
    loginErrorBox.hidden = true;
  }

  // Check URL query error indicators (e.g. redirected after deactivation)
  const params = new URLSearchParams(window.location.search);
  if (params.get('error') === 'deactivated') {
    showLoginError('Your account has been deactivated. Please contact an administrator.');
  } else if (params.get('error') === 'missing_profile') {
    showLoginError('Your account profile is not configured in Firestore. Please contact an administrator.');
  }

  // Modal helpers
  function openResetModal() {
    if (!resetModal) return;
    resetModal.hidden = false;
    if (resetFeedback) {
      resetFeedback.hidden = true;
      resetFeedback.textContent = '';
    }
    if (resetEmailInput && emailInput?.value) {
      resetEmailInput.value = emailInput.value.trim();
    }
    resetEmailInput?.focus();
  }

  function closeResetModal() {
    if (!resetModal) return;
    resetModal.hidden = true;
  }

  openResetBtn?.addEventListener('click', openResetModal);
  closeResetBtns.forEach((btn) => btn.addEventListener('click', closeResetModal));
  resetModal?.addEventListener('click', (e) => {
    if (e.target === resetModal) closeResetModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && resetModal && !resetModal.hidden) {
      closeResetModal();
    }
  });

  // Handle placeholder Firebase config cleanly
  if (!isFirebaseConfigured()) {
    if (configBanner) configBanner.hidden = false;
    loginForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      showLoginError(
        'Firebase credentials are not configured yet. Add them to .env and run `node scripts/generate-env.mjs` to enable Sign In.'
      );
    });
    resetForm?.addEventListener('submit', (e) => {
      e.preventDefault();
      if (resetFeedback) {
        resetFeedback.className = 'alert alert-error';
        resetFeedback.textContent = 'Firebase is not configured yet. Configure .env and run `node scripts/generate-env.mjs` first.';
        resetFeedback.hidden = false;
      }
    });
    return;
  }

  // Auto-redirect already authenticated active users to their role dashboard
  onAuthStateChanged(auth, async (firebaseUser) => {
    if (!firebaseUser) return;
    try {
      const profile = await fetchUserProfile(firebaseUser.uid);
      if (profile && profile.isActive === true) {
        window.location.replace(getRoleLandingPath(profile.role, true));
      } else if (profile && profile.isActive === false) {
        await signOut(auth);
        showLoginError('Your account has been deactivated. Please contact an administrator.');
      }
    } catch (err) {
      console.error('Session check failed:', err);
    }
  });

  // Email/Password Sign-In
  loginForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLoginError();

    const email = emailInput.value.trim();
    const password = passwordInput.value;

    if (!email || !password) {
      showLoginError('Please enter both your email address and password.');
      return;
    }

    loginSubmitBtn.disabled = true;
    loginSubmitBtn.textContent = 'Signing in...';

    try {
      const credential = await signInWithEmailAndPassword(auth, email, password);
      const profile = await fetchUserProfile(credential.user.uid);

      if (!profile) {
        await signOut(auth);
        showLoginError('No user profile was found for this account. Please contact an administrator.');
        return;
      }

      if (profile.isActive !== true) {
        await signOut(auth);
        showLoginError('Your account has been deactivated. Please contact an administrator.');
        return;
      }

      window.location.href = getRoleLandingPath(profile.role, true);
    } catch (error) {
      console.error('Sign-in failed:', error);
      showLoginError(mapAuthError(error));
    } finally {
      loginSubmitBtn.disabled = false;
      loginSubmitBtn.textContent = 'Sign In';
    }
  });

  // Password Reset Form
  resetForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = resetEmailInput.value.trim();
    if (!email) return;

    resetSubmitBtn.disabled = true;
    resetSubmitBtn.textContent = 'Sending...';

    try {
      await sendPasswordResetEmail(auth, email);
      resetFeedback.className = 'alert alert-info';
      resetFeedback.textContent = `If an account exists for ${email}, a password reset link has been sent.`;
      resetFeedback.hidden = false;
    } catch (error) {
      resetFeedback.className = 'alert alert-error';
      resetFeedback.textContent = mapAuthError(error);
      resetFeedback.hidden = false;
    } finally {
      resetSubmitBtn.disabled = false;
      resetSubmitBtn.textContent = 'Send Reset Link';
    }
  });
}

initLoginPage();
