// Account-wide live alert listener + shared Desktop Alerts settings control.
// Runs whenever you're signed in so tab badges, Dock/taskbar badges and opt-in desktop alerts
// work immediately, even without a Notifications column open or before its backlog finishes.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Accounts } from './account';
import type { Cast } from './api';
import { watchAccount } from './firehose';
import { useCombinedFirehose } from './sources';
import { treatAmount, useReceivedTreats } from './treat';
import { needsIosHomeScreen, normalizeMutedFids, reportAlert, sendTestAlert, setDesktopAlerts, setIncludeReactions, syncPushSubscription, useDesktopAlerts } from './alerts';
import { t } from './i18n';

function directWhy(c: Cast, fid: number): 'reply' | 'quote' | 'mention' | null {
  if (c.fid === fid) return null;
  if (c.parent?.fid === fid) return 'reply';
  if (c.embeds.some((e) => e.castId?.fid === fid)) return 'quote';
  if (c.mentions.includes(fid)) return 'mention';
  return null;
}

function AccountWatcher({ fid, muted, boardId }: { fid: number; muted: Set<string>; boardId: string }) {
  const fh = useCombinedFirehose();
  const mountedAt = useRef(Date.now());
  const seenTreats = useRef<Set<string> | null>(null);

  useEffect(() => watchAccount(fid), [fid]);

  const isMuted = (f: number) => muted.has(`farcaster:${f}`) || muted.has(`hypersnap:${f}`);

  // Live replies, quotes and mentions straight from the firehose (no backlog wait)
  useEffect(() => {
    for (const c of fh.casts) {
      if (c.ts <= mountedAt.current) continue;
      if (fh.removed.has(c.hash) || isMuted(c.fid)) continue;
      const why = directWhy(c, fid);
      if (!why) continue;
      reportAlert({ key: `c:${c.hash}`, boardId, kind: why, cast: c, body: c.text });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fh.casts, fh.removed, fid, muted, boardId]);

  // Live likes, recasts and new followers (only fires if the user opted in via "includeReactions")
  useEffect(() => {
    for (const a of fh.actions) {
      if (a.targetFid !== fid || a.fid === fid) continue;
      if (a.ts <= mountedAt.current || isMuted(a.fid)) continue;
      const key = a.kind === 'follow' ? `f:${a.fid}:${a.ts}` : `a:${a.kind}:${a.fid}:${a.target?.hash ?? a.ts}`;
      reportAlert({ key, boardId, kind: a.kind, actorFid: a.fid, actorNetwork: a.network });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fh.actions, fid, muted, boardId]);

  // Live treats (polled in background too)
  const treats = useReceivedTreats(fid);
  useEffect(() => {
    const keyOf = (tr: (typeof treats)[number]) => `t:${tr.hash ?? tr.ts}`;
    if (!seenTreats.current) {
      seenTreats.current = new Set(treats.map(keyOf));
      // Alert if a brand-new treat landed strictly after mount before first fetch returned
      for (const tr of treats) {
        if (tr.ts <= mountedAt.current) continue;
        if (tr.from?.fid && isMuted(tr.from.fid)) continue;
        const amt = tr.decimals === null ? t('A treat') : `+${treatAmount(tr)}${tr.symbol ? ` ${tr.symbol}` : ''}`;
        const who = tr.from?.username ? `@${tr.from.username}` : tr.from?.name ?? undefined;
        reportAlert({ key: keyOf(tr), boardId, kind: 'treat', authorName: who, body: tr.note ? `${amt} · "${tr.note}"` : amt });
      }
      return;
    }
    for (const tr of treats) {
      const k = keyOf(tr);
      if (seenTreats.current.has(k)) continue;
      seenTreats.current.add(k);
      if (tr.ts <= mountedAt.current) continue;
      if (tr.from?.fid && isMuted(tr.from.fid)) continue;
      const amt = tr.decimals === null ? t('A treat') : `+${treatAmount(tr)}${tr.symbol ? ` ${tr.symbol}` : ''}`;
      const who = tr.from?.username ? `@${tr.from.username}` : tr.from?.name ?? undefined;
      reportAlert({ key: k, boardId, kind: 'treat', authorName: who, body: tr.note ? `${amt} · "${tr.note}"` : amt });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treats, fid, muted, boardId]);

  return null;
}

/** Mounted at the app root whenever the user is signed in. */
export function LiveAccountAlerts({ accounts, muted, boardId }: { accounts: Accounts; muted: Set<string>; boardId: string }) {
  const alerts = useDesktopAlerts();
  const fids = useMemo(
    () => [...new Set([accounts.farcaster?.fid, accounts.hypersnap?.fid].filter((f): f is number => !!f))],
    [accounts.farcaster?.fid, accounts.hypersnap?.fid],
  );
  const mutedFids = useMemo(() => {
    const raw: number[] = [];
    for (const entry of muted) {
      const fid = Number(entry.slice(entry.indexOf(':') + 1));
      if (Number.isSafeInteger(fid) && fid > 0) raw.push(fid);
    }
    return normalizeMutedFids(raw);
  }, [muted]);
  const mutedKey = mutedFids.join(',');
  // Keep Web Push subscription synced whenever alerts/reactions/accounts/mutes change
  useEffect(() => {
    if (!fids.length || !alerts.enabled) return;
    void syncPushSubscription(accounts, mutedFids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fids.join(','), alerts.enabled, alerts.includeReactions, mutedKey]);
  if (!fids.length) return null;
  return (
    <>
      {fids.map((fid) => (
        <AccountWatcher key={fid} fid={fid} muted={muted} boardId={boardId} />
      ))}
    </>
  );
}

/** Shared toggle + test button used in both ⚙ Settings and Notifications column settings. */
export function DesktopAlertsSetting() {
  const alerts = useDesktopAlerts();
  const [testing, setTesting] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  if (!alerts.supported) {
    if (!needsIosHomeScreen()) return null;
    return (
      <div className="field desktop-alerts-field">
        <p className="hint">{t('On iPhone or iPad, tap Share → Add to Home Screen to turn on push alerts.')}</p>
      </div>
    );
  }
  const runTest = async () => {
    setTesting(true);
    setNote(null);
    const res = await sendTestAlert();
    setNote({ ok: res.ok, text: res.message });
    setTesting(false);
  };

  return (
    <div className="field desktop-alerts-field">
      <div className="desktop-alerts-row">
        <label className="check">
          <input
            type="checkbox"
            checked={alerts.enabled}
            disabled={alerts.permission === 'denied'}
            onChange={async (e) => {
              setNote(null);
              const next = await setDesktopAlerts(e.target.checked);
              if (next.enabled) void syncPushSubscription();
            }}
          />
          {t('Push & desktop alerts for replies, mentions & treats')}
        </label>
        <button className="link desktop-alerts-test" disabled={testing} onClick={() => void runTest()}>
          {testing ? t('Sending…') : t('Test')}
        </button>
      </div>
      {alerts.enabled && (
        <label className="check desktop-alerts-sub">
          <input
            type="checkbox"
            checked={alerts.includeReactions}
            onChange={(e) => {
              setIncludeReactions(e.target.checked);
              void syncPushSubscription();
            }}
          />
          {t('Also alert for likes, recasts & new followers')}
        </label>
      )}
      {alerts.permission === 'denied' && (
        <p className="hint">{t('Blocked in your browser or OS settings. Allow notifications for tabbycats.party to turn this on.')}</p>
      )}
      {note && <p className={note.ok ? 'hint' : 'error'}>{note.text}</p>}
    </div>
  );
}
