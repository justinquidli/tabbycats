import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { loadLocale, locale } from './i18n';
import './theme'; // Tabby Cat or Black Cat, applied before the first paint
import './styles.css';

// After a deploy, an open tab can ask for code files that no longer exist. Reload once to pick up the new version.
window.addEventListener('vite:preloadError', () => {
  try {
    if (sessionStorage.getItem('tabbycats:reloaded')) return;
    sessionStorage.setItem('tabbycats:reloaded', '1');
  } catch {
    /* ignore */
  }
  window.location.reload();
});
// …and so that never happens on a tap: fetch the code behind Treat, posting and photo uploads while the app is
// idle, so it's already here if a deploy replaces those files later (otherwise the tap would turn into a reload).
// About 40 KB, after the feeds have loaded.
const warm = () => {
  for (const load of [() => import('./tips'), () => import('@noble/curves/ed25519'), () => import('@noble/hashes/blake3'), () => import('@noble/curves/secp256k1')]) load().catch(() => {});
};
setTimeout(() => ('requestIdleCallback' in window ? requestIdleCallback(warm, { timeout: 5000 }) : warm()), 4000);
try {
  setTimeout(() => sessionStorage.removeItem('tabbycats:reloaded'), 10000);
} catch {
  /* ignore */
}

// tabbycats.party/verify: the list proof checker, a page of its own (loaded only there)
const VerifyPage = lazy(() => import('./VerifyPage'));
const mount = () =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {location.pathname === '/verify' ? (
        <Suspense fallback={null}>
          <VerifyPage />
        </Suspense>
      ) : (
        <App />
      )}
    </StrictMode>,
  );
if (locale === 'en') mount();
else void loadLocale().then(mount);
