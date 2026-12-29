// TabbyCats in your language: Japanese or Korean when your browser prefers it, English otherwise.
// Nothing pops up and nothing changes for anyone else; About has a switch. Words are looked up by their
// English text, so anything not translated yet simply stays in English. "Casts" stays キャスト / 캐스트,
// as Farcaster's Japanese and Korean communities say it.
export type Locale = 'en' | 'ja' | 'ko';
const PICK = 'tabbycats:lang';

function detect(): Locale {
  try {
    const chosen = localStorage.getItem(PICK);
    if (chosen === 'en' || chosen === 'ja' || chosen === 'ko') return chosen;
  } catch {
    /* private mode */
  }
  for (const l of typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []) {
    const base = String(l).toLowerCase().split('-')[0];
    if (base === 'ja' || base === 'ko') return base;
    if (base === 'en') return 'en';
  }
  return 'en';
}

export const locale: Locale = detect();
if (typeof document !== 'undefined') document.documentElement.lang = locale;

/** Pick a language (or 'auto' to follow the browser again); the page reloads in it */
export function setLocale(l: Locale | 'auto') {
  try {
    if (l === 'auto') localStorage.removeItem(PICK);
    else localStorage.setItem(PICK, l);
  } catch {
    /* private mode */
  }
  location.reload();
}
export const chosenLocale = (): Locale | 'auto' => {
  try {
    const c = localStorage.getItem(PICK);
    return c === 'en' || c === 'ja' || c === 'ko' ? c : 'auto';
  } catch {
    return 'auto';
  }
};

// Short time spans the way each language writes them: 3m · 3分 · 3분
const UNITS: Record<Locale, Record<'s' | 'm' | 'h' | 'd', string>> = {
  en: { s: 's', m: 'm', h: 'h', d: 'd' },
  ja: { s: '秒', m: '分', h: '時間', d: '日' },
  ko: { s: '초', m: '분', h: '시간', d: '일' },
};
export const span = (n: number, u: 's' | 'm' | 'h' | 'd') => `${n}${UNITS[locale][u]}`;

type Dict = Record<string, string>;
let activeDict: Dict | undefined;
let loading: Promise<void> | null = null;

/** Load the non-English translation dictionary on demand (no-op for English). */
export function loadLocale(): Promise<void> {
  if (locale === 'en' || activeDict) return Promise.resolve();
  loading ??= import('./i18n/dict')
    .then((m) => {
      activeDict = m.DICT[locale];
    })
    .catch(() => {
      /* fall back to English if chunk load fails */
    });
  return loading;
}

/** The text in the current language; {name}-style blanks are filled from `vars` */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = (locale === 'en' ? undefined : activeDict?.[en]) ?? en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}
