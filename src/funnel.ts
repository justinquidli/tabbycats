// Anonymous sign-in counters: which step people reach (opened sign-in → picked a network → saw the QR
// or wallet step → done), and what made them open it (like, reply, the top bar…). Only the step and
// the reason are sent: no account, no address, no device details. Counted in Cloudflare's Analytics
// Engine (free; no storage writes). Lets us see where sign-ins stall instead of guessing.
// Also counts shared tabs: links made (counted by the Worker) and tabs added from one ('new' = a first visit),
// with which shared tab it was (its tabbycats.party/f/<id>), so curators can later see how often theirs is added.
// And lists and keyword tabs made from Create a new tab (just the kind: how many get made, shared or not).
export type Why = 'topbar' | 'like' | 'recast' | 'reply' | 'quote' | 'follow' | 'treat' | 'personal' | 'nudge' | 'link' | 'other' | 'new' | 'list' | 'keywords';
export type Step = 'chooser' | 'open_farcaster' | 'open_hypersnap' | 'fc_qr' | 'farcaster_done' | 'hypersnap_done' | 'nudge_shown' | 'nudge_dismissed' | 'share_added' | 'tab_made';

export function track(step: Step, why: Why | '' = '', list?: string) {
  try {
    const body = JSON.stringify({ step, why, ...(list ? { list } : {}) });
    if (!navigator.sendBeacon?.('/api/funnel', body)) fetch('/api/funnel', { method: 'POST', body, keepalive: true }).catch(() => {});
  } catch {
    /* counting never gets in the way */
  }
}
