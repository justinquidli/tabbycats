import { useEffect, useRef, useState } from 'react';
import { chosenLocale, locale, setLocale, t } from './i18n';
import { setTheme, useTheme } from './theme';
import { boardIdFromText, makeBoardLink } from './board';
import type { AppState } from './store';
import { HYPERSNAP_NODES, NETWORKS, type Network, switchHypersnapNode } from './api';
import { Logo } from './logo';
import { Window } from './Window';
import { BadgeSetting } from './badges';
import { loadAccounts } from './account';
import { DesktopAlertsSetting } from './LiveAlerts';

type Status = 'checking' | 'live' | 'down';

const ACCOUNTS: Record<Network, { label: string; href: string }> = {
  farcaster: { label: '@tabbycats', href: 'https://farcaster.xyz/tabbycats' },
  hypersnap: { label: '@tabbycats', href: 'https://quilcast.com/u/4294967372' },
};

function useNodeStatus(url: string) {
  const [status, setStatus] = useState<Status>('checking');
  useEffect(() => {
    let live = true;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    fetch(`${url}/v1/info`, { signal: ctrl.signal })
      .then((r) => live && setStatus(r.ok ? 'live' : 'down'))
      .catch(() => live && setStatus('down'))
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      ctrl.abort();
    };
  }, [url]);
  return status;
}

function NodeRow({ network, url }: { network: Network; url: string }) {
  const status = useNodeStatus(url);
  const inUse = NETWORKS[network].node === url;
  return (
    <li className={`node-row${inUse ? '' : ' node-spare'}`}>
      <span className={`net net-${network}`}>{NETWORKS[network].label}</span>
      <code title={url}>{url.replace(/^https:\/\//, '')}</code>
      <span className="node-side">
        <span className={`node-status ${status}`}>
          <span className="node-dot" aria-hidden="true" />
          {status === 'checking' ? t('Checking…') : status === 'live' ? (locale === 'en' ? 'Live' : t('Online')) : t("Can't reach")}
        </span>
        {!inUse && (
          <button className="btn-quiet node-use" onClick={() => switchHypersnapNode(url)}>
            {t('Use this')}
          </button>
        )}
      </span>
    </li>
  );
}

/** The link-making part of "Move to another device": also offered under "Create a new tab" */
export function MoveBoardLink({ state }: { state: AppState }) {
  const [link, setLink] = useState<{ url: string; qr: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const make = async () => {
    setBusy(true);
    setError('');
    try {
      const url = await makeBoardLink(state);
      const QR = (await import('qrcode')).default;
      const qr = await QR.toDataURL(url, { margin: 1, width: 200, color: { dark: '#2b1700', light: '#fff8ea' } });
      setLink({ url, qr });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {link ? (
        <div className="move-board">
          <img className="qr" src={link.qr} alt={t('QR code with the link to your board')} />
          <button
            className="btn-quiet"
            onClick={async () => {
              await navigator.clipboard.writeText(link.url).catch(() => {});
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}
          >
            {copied ? t('Link copied ✓') : t('🔗 Copy link')}
          </button>
          <p className="hint">{t('On your phone, open TabbyCats and tap “📷 Scan the QR”.')}</p>
        </div>
      ) : (
        <div className="move-actions">
          <button className="btn-quiet" disabled={busy || !state.columns.length} onClick={make}>
            {busy ? t('Making link…') : t('📦 Make a link')}
          </button>
          <PasteBoardLink />
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </>
  );
}

/** Take in a board by scanning its QR or pasting its link, inside TabbyCats: links never open in the iPhone's home-screen apps, they open in the browser */
export function PasteBoardLink() {
  const [typing, setTyping] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const open = (value: string) => {
    const id = boardIdFromText(value);
    if (!id) return setError(t("That's not a link to tabs. Make one with “Make a link” on your other device."));
    setError('');
    setTyping(false);
    setText('');
    window.dispatchEvent(new CustomEvent('tabbycats:board', { detail: id }));
  };
  const paste = async () => {
    const clip = await navigator.clipboard?.readText?.().catch(() => '');
    if (clip && boardIdFromText(clip)) return open(clip);
    setTyping(true); // nothing usable on the clipboard (or no permission): paste it by hand
  };
  return (
    <div className="paste-board">
      {typing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            open(text);
          }}
        >
          <input autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder="https://tabbycats.party/b/…" aria-label={t('Link to your tabs')} autoCapitalize="off" autoCorrect="off" spellCheck={false} inputMode="url" />
          <button className="btn" disabled={!text.trim()}>
            {t('Open')}
          </button>
        </form>
      ) : scanning ? (
        <QrScanner
          onCode={(text) => {
            if (!boardIdFromText(text)) return false; // some other QR: keep looking
            setScanning(false);
            open(text);
            return true;
          }}
          onClose={(err) => {
            setScanning(false);
            if (err) setError(err);
          }}
        />
      ) : (
        <div className="paste-board-actions">
          {canScan && (
            <button className="btn-quiet" onClick={() => (setError(''), setScanning(true))}>
              {t('📷 Scan the QR')}
            </button>
          )}
          <button className="btn-quiet" onClick={paste}>
            {t('📋 Paste a link')}
          </button>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
}

const canScan = typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** The camera, inside TabbyCats: reads the QR from your other device (the iPhone's camera app would open it in the browser instead) */
function QrScanner({ onCode, onClose }: { onCode: (text: string) => boolean; onClose: (error?: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let raf = 0;
    let stopped = false;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
      } catch {
        return onClose(t('TabbyCats couldn\'t use the camera. Allow it in your settings, or paste the link instead.'));
      }
      if (stopped) return stream.getTracks().forEach((tr) => tr.stop());
      const jsQR = (await import('jsqr')).default; // only loaded when someone scans
      const v = video.current!;
      v.srcObject = stream;
      await v.play().catch(() => {});
      const tick = () => {
        if (stopped) return;
        if (v.videoWidth && ctx) {
          const scale = Math.min(1, 640 / v.videoWidth); // smaller frames decode faster
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (code?.data && onCode(code.data)) return;
        }
        raf = requestAnimationFrame(tick);
      };
      tick();
    })();
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="qr-scanner">
      <video ref={video} muted playsInline aria-label={t('Camera')} />
      <p className="hint">{t('Point it at the QR code on your other device.')}</p>
      <button className="btn-quiet" onClick={() => onClose()}>
        {t('Cancel')}
      </button>
    </div>
  );
}

function MoveBoard({ state }: { state: AppState }) {
  return (
    <section className="about-section">
      <h3>{t('Move to another device')}</h3>
      <p className="hint">{t('Send your tabs, mutes, sticker packs and settings to another device. The link works once, for an hour.')}</p>
      <MoveBoardLink state={state} />
    </section>
  );
}

export function AboutModal({ state, onClose }: { state: AppState; onClose: () => void }) {
  // One badge setting per account (both sign-ins being the same account: one)
  const signedIn = Object.values(loadAccounts()).filter((a, i, all): a is NonNullable<typeof a> => !!a && all.findIndex((b) => b?.fid === a.fid) === i);
  return (
    <Window label={t('Settings')} className="about" onClose={onClose}>
        <Logo className="about-logo" />
        <h2>TabbyCats</h2>
        <p className="about-tagline">{t('Curate multiple feeds on Farcaster & Hypersnap as tabs in a single client, meow!')} 😺</p>

        {/* two columns on wide screens, so About fits without scrolling */}
        <div className="about-cols">
          <div className="about-col">
            <section className="about-section">
              <h3>{t('Where your feeds come from')}</h3>
              <p className="hint">{t('Straight from these public nodes, with no algorithm. If a Hypersnap node is down, switch to another.')}</p>
              <ul className="node-list">
                <NodeRow network="farcaster" url={NETWORKS.farcaster.node} />
                {[NETWORKS.hypersnap.node, ...HYPERSNAP_NODES.filter((u) => u !== NETWORKS.hypersnap.node)].map((u) => (
                  <NodeRow key={u} network="hypersnap" url={u} />
                ))}
              </ul>
            </section>

            <ThemeSetting />

            <section className="about-section">
              <h3>{t('Language')}</h3>
              <div className="switch small source-switch lang-switch" role="radiogroup" aria-label={t('Language')}>
                {(
                  [
                    ['auto', t('Follow my browser')],
                    ['en', 'English'],
                    ['ja', '日本語'],
                    ['ko', '한국어'],
                  ] as const
                ).map(([l, label]) => (
                  <button key={l} role="radio" aria-checked={chosenLocale() === l} className={chosenLocale() === l ? 'on' : ''} onClick={() => chosenLocale() !== l && setLocale(l)}>
                    {label}
                  </button>
                ))}
              </div>
            </section>

            {signedIn.length > 0 && (
              <section className="about-section">
                <h3>{t('Notifications & alerts')}</h3>
                <DesktopAlertsSetting />
              </section>
            )}

          </div>
          <div className="about-col">
            <section className="about-section">
              <h3>{t('Your stuff')}</h3>
              <p className="hint">
                {t("Your tabs, mutes and posting key stay in this browser; there's no TabbyCats account. Photos and videos go to public hosts as soon as you add them, and can't be deleted there.")}{' '}
                <a href="/terms" target="_blank" rel="noopener">
                  {t('Privacy and terms')}
                </a>
              </p>
            </section>

            <MoveBoard state={state} />

            {/* Your TabbyCats badge: earned by casting from TabbyCats in the last 7 days, yours to hide */}
            {signedIn.length > 0 && (
              <section className="about-section">
                <h3>{t('Your badge')}</h3>
                <p className="hint">{t("A paw beside your name, seen only in TabbyCats, while you've cast from it in the last 7 days.")}</p>
                {signedIn.map((a) => (
                  <BadgeSetting key={a.fid} account={a} />
                ))}
              </section>
            )}

            <section className="about-section">
              <h3>{t('Follow along')}</h3>
              <ul className="about-links">
                {(Object.keys(ACCOUNTS) as Network[]).map((n) => (
                  <li key={n}>
                    <span className={`net net-${n}`}>{NETWORKS[n].label}</span>
                    <a href={ACCOUNTS[n].href} target="_blank" rel="noreferrer noopener">
                      {ACCOUNTS[n].label} ↗
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>

        <p className="about-foot">
          <a href="https://github.com/justinquidli/tabbycats" target="_blank" rel="noreferrer noopener">
            {t('Open source on GitHub')}
          </a>{' '}
          · MIT · {t('client list from')}{' '}
          <a href="https://forkcaster.xyz" target="_blank" rel="noreferrer noopener">
            Forkcaster
          </a>{' '}
          ·{' '}
          <a href="/terms" target="_blank" rel="noopener">
            {t('Privacy and terms')}
          </a>
        </p>
    </Window>
  );
}

// Appearance: Tabby Cat (light, the default), Black Cat (dark), or whatever the device is set to
function ThemeSetting() {
  const { theme } = useTheme();
  return (
    <section className="about-section">
      <h3>{t('Appearance')}</h3>
      <div className="switch small source-switch lang-switch" role="radiogroup" aria-label={t('Appearance')}>
        {(
          [
            ['light', t('Tabby Cat')],
            ['dark', t('Black Cat')],
            ['device', t('Device')],
          ] as const
        ).map(([v, label]) => (
          <button key={v} role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => setTheme(v)}>
            {label}
          </button>
        ))}
      </div>
      <p className="hint">{t("Device: Follows your phone or computer's light or dark setting.")}</p>
    </section>
  );
}

