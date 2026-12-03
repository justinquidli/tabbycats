import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './race'; // the black cat, applied before the first paint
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
try {
  setTimeout(() => sessionStorage.removeItem('tabbycats:reloaded'), 10000);
} catch {
  /* ignore */
}

// tabbycats.party/verify: the list proof checker, a page of its own (loaded only there)
const VerifyPage = lazy(() => import('./VerifyPage'));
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
