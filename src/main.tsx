import {createRoot} from 'react-dom/client';
import {registerSW} from 'virtual:pwa-register';
import App from './App.tsx';
import './index.css';

if ('serviceWorker' in navigator) {
  let hasActiveController = Boolean(navigator.serviceWorker.controller);
  let hasReloadedForUpdate = false;

  const triggerSafeReload = () => {
    if (hasReloadedForUpdate) {
      return;
    }
    hasReloadedForUpdate = true;
    window.location.reload();
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hasActiveController) {
      hasActiveController = true;
      return;
    }
    triggerSafeReload();
  });

  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      void updateSW(true);
    },
    onNeedReload() {
      triggerSafeReload();
    },
    onRegisteredSW(_swUrl, registration) {
      if (!registration) {
        return;
      }

      const checkForUpdate = () => {
        if (navigator.onLine) {
          void registration.update().catch(() => undefined);
        }
      };

      checkForUpdate();

      window.addEventListener('focus', checkForUpdate);
      window.addEventListener('online', checkForUpdate);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          checkForUpdate();
        }
      });

      window.setInterval(checkForUpdate, 60 * 1000);
    },
  });
}

createRoot(document.getElementById('root')!).render(<App />);
