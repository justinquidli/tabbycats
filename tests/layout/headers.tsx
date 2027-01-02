// Layout test page (run by scripts/test-layout.mjs, not part of the app): the real cast card and the
// real quoted-cast box, with awkward names, at the widths a phone column gets. The script measures
// every header on it.
import { createRoot } from 'react-dom/client';
import { type Cast, primeProfile } from '../../src/api';
import { primeCounts } from '../../src/counts';
import { CastCard, QuoteBox } from '../../src/CastCard';
import '../../src/styles.css';

// fids 1–5 have the TabbyCats badge (the test serves /api/badges), 6 doesn't
const NAMES = [
  { fid: 1, display: 'Chukwuka Osakwe', username: 'chukwukaosakwe' }, // the one from the bug report
  { fid: 2, display: 'Maximilian Alexander von Hohenberg-Schwarzenstein', username: 'maximilianvonhohenberg' },
  { fid: 3, display: '田中太郎の猫アカウントです', username: 'tanakataro' },
  { fid: 4, display: '🐈‍⬛ meowdy 🐈‍⬛ 🐾🐾', username: 'meowdy' },
  { fid: 5, display: 'jo', username: 'j' },
  { fid: 6, display: 'Chukwuka Osakwe Without A Badge', username: 'chukwukanobadge' },
];
const WIDTHS = [240, 280, 320, 360, 400]; // a tab's width on phones (and narrow desktop columns)

for (const n of NAMES) primeProfile('farcaster', n);
// Exercise the reaction row with large counts + active ("Liked"/"Recasted") states as well as empty counts
primeCounts(`0x${(1).toString(16).padStart(40, '0')}`, { replies: 123, recasts: 45, likes: 999, liked: true, recasted: true });
primeCounts(`0x${(2).toString(16).padStart(40, '0')}`, { replies: 8, recasts: 14, likes: 62 });

const cast = (fid: number): Cast => ({
  network: 'farcaster',
  hash: `0x${fid.toString(16).padStart(40, '0')}`,
  fid,
  ts: Date.now() - 86_400_000,
  text: 'yeah, this is crazy. you are our last line of defence',
  mentions: [],
  mentionsPositions: [],
  embeds: [],
});

createRoot(document.getElementById('root')!).render(
  // Plain blocks, as in a tab (a grid or flex parent would let a card grow past the tab's width)
  <div style={{ padding: 8 }}>
    {WIDTHS.map((w) => (
      <section key={w} data-width={w} style={{ width: w, marginBottom: 16 }}>
        {NAMES.map((n) => (
          <div key={n.fid} style={{ marginBottom: 8 }}>
            <CastCard cast={cast(n.fid)} onMute={() => {}} />
            {/* a quote sits inside a cast's body, beside its picture, as in the app */}
            <article className="cast">
              <div className="pfp" />
              <div className="cast-body">
                <div className="embeds">
                  <QuoteBox cast={cast(n.fid)} />
                </div>
              </div>
            </article>
          </div>
        ))}
      </section>
    ))}
  </div>,
);
