// tabbycats.party/terms: show the language TabbyCats is set to (or ?lang=), and go dark with the black cat.
// Same rules as src/i18n.ts and src/race.ts, read from the same storage, nothing written back.
(() => {
  const TITLES = { en: 'Privacy and terms · TabbyCats', ja: 'プライバシーと利用規約 · TabbyCats', ko: '개인정보와 이용약관 · TabbyCats' };
  const ok = (l) => l === 'en' || l === 'ja' || l === 'ko';
  const pick = () => {
    const q = new URLSearchParams(location.search).get('lang');
    if (ok(q)) return q;
    try {
      const chosen = localStorage.getItem('tabbycats:lang');
      if (ok(chosen)) return chosen;
    } catch {}
    for (const l of navigator.languages ?? [navigator.language]) {
      const base = String(l).toLowerCase().split('-')[0];
      if (base === 'ja' || base === 'ko' || base === 'en') return base;
    }
    return 'en';
  };
  try {
    const race = JSON.parse(localStorage.getItem('tabbycats:race') ?? 'null');
    const preview = sessionStorage.getItem('tabbycats:blackcat') === '1';
    if (preview || (race && race.hypersnap > race.farcaster)) document.documentElement.classList.add('black-cat');
  } catch {}
  const show = (lang) => {
    document.documentElement.lang = lang;
    document.title = TITLES[lang];
    for (const a of document.querySelectorAll('article')) a.hidden = a.lang !== lang;
  };
  document.addEventListener('DOMContentLoaded', () => {
    show(pick());
    // switching here only changes this page, not the app's language
    document.addEventListener('click', (e) => {
      const a = e.target.closest?.('a[data-lang]');
      if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
      e.preventDefault();
      history.replaceState(null, '', `?lang=${a.dataset.lang}${location.hash}`);
      show(a.dataset.lang);
    });
  });
})();
