// Anonymous sign-in counters: which step people reach (opened sign-in → picked a network → saw the QR
// or wallet step → done), and what made them open it (like, reply, the top bar…). Only the step and
// the reason are sent: no account, no address, no device details. Counted in Cloudflare's Analytics
// Engine (free; no storage writes). Lets us see where sign-ins stall instead of guessing.
export type Why = 'topbar' | 'like' | 'recast' | 'reply' | 'quote' | 'follow' | 'treat' | 'personal' | 'nudge' | 'other';
export type Step = 'chooser' | 'open_farcaster' | 'open_hypersnap' | 'fc_qr' | 'farcaster_done' | 'hypersnap_done' | 'nudge_shown' | 'nudge_dismissed';

export function track(step: Step, why: Why | '' = '') {
  try {
    const body = JSON.stringify({ step, why });
    if (!navigator.sendBeacon?.('/api/funnel', body)) fetch('/api/funnel', { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    /* counting never gets in the way */
  }
}
