/**
 * pwa.js
 * Registers the root Service Worker (works on localhost and GitHub Pages subpaths)
 * and wires the optional one-click "Install App" button when supported by the browser.
 */

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    return;
  }

  const isRootPage = document.body?.dataset?.page === 'login';
  const swPath = isRootPage ? './sw.js' : '../sw.js';
  const scopePath = isRootPage ? './' : '../';

  window.addEventListener('load', () => {
    navigator.serviceWorker.register(swPath, { scope: scopePath }).catch((err) => {
      console.warn('Service worker registration skipped:', err);
    });
  });
}

function initInstallPrompt() {
  const installBtn = document.getElementById('pwaInstallBtn');
  if (!installBtn) return;

  let deferredPrompt = null;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    installBtn.hidden = false;
  });

  installBtn.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    installBtn.disabled = true;
    try {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } finally {
      deferredPrompt = null;
      installBtn.disabled = false;
      installBtn.hidden = true;
    }
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installBtn.hidden = true;
  });
}

registerServiceWorker();
initInstallPrompt();
