// tabbycats.party/verify?list=<any list link>: checks a caster-list's proof in your own browser, step by
// step, with links to the raw data. The same three checks docs/caster-list.md describes, so anyone can redo them.
import { useEffect, useState } from 'react';
import { getProfile } from './api';
import { locale, t } from './i18n';

type Step = { ok: boolean | null; title: string; detail: string; link?: { href: string; label: string } };
const README = 'https://github.com/justinquidli/tabbycats/blob/main/docs/caster-list.md#verification';
const FARCASTER = 'https://snap.farcaster.xyz:3381';
const HYPERSNAP = 'https://haatz.quilibrium.com';
const bytes = (hex: string) => Uint8Array.from((hex.replace(/^0x/, '').match(/../g) ?? []).map((b) => parseInt(b, 16)));
const hexOf = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function check(L: any): Promise<Step[]> {
  const steps: Step[] = [];
  const p = L?.proof;
  if (!p) return [{ ok: false, title: t('Not signed'), detail: t("This list doesn't carry a curator's signature (yet). It may have been edited since it was signed.") }];
  // 1. the contents' fingerprint
  // (a list with an id also signs its id and revision; lists signed before ids existed don't)
  // A list with view settings (hide replies, hidden apps, languages) signs those too: the same three
  // extra entries worker/lists.js adds, so a list without any hashes as it did before they existed
  const hasView = L.hideReplies === true || (Array.isArray(L.hideApps) && L.hideApps.length > 0) || (Array.isArray(L.languages) && L.languages.length > 0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const view = hasView ? [L.hideReplies === true, Array.isArray(L.hideApps) ? L.hideApps.map((a: any) => Number(a?.fid)) : [], L.languages ?? []] : [];
  const canonical = L.id
    ? JSON.stringify(['caster-list', 1, L.id, L.revision, L.name, L.description ?? '', L.emoji ?? '', L.network, L.accounts ?? [], L.words ?? [], L.only ?? [], ...view])
    : JSON.stringify(['caster-list', 1, L.name, L.description ?? '', L.emoji ?? '', L.network, L.accounts ?? [], L.words ?? [], L.only ?? [], ...view]);
  const hash = hexOf(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical)));
  steps.push({ ok: `sha256:${hash}` === p.contentHash, title: t('The contents match what was signed'), detail: L.id
    ? t('SHA-256 of the list (id, revision {rev}, name, description, emoji, network, {n} accounts, words) is {hash}…, the hash in the proof is {proof}…', { rev: L.revision, n: L.accounts?.length ?? 0, hash: hash.slice(0, 16), proof: String(p.contentHash).slice(7, 23) })
    : t('SHA-256 of the list (name, description, emoji, network, {n} accounts, words) is {hash}…, the hash in the proof is {proof}…', { n: L.accounts?.length ?? 0, hash: hash.slice(0, 16), proof: String(p.contentHash).slice(7, 23) }) });
  // 2. the signature
  const message = `caster-list v1\ncurator fid: ${p.fid}\ncontent: sha256:${hash}\nsigned at: ${p.signedAt}`;
  let sigOk = false;
  try {
    const { ed25519 } = await import('@noble/curves/ed25519');
    // proof.message is a readable copy of what was signed: optional, but if it's there it has to match
    sigOk = (p.message === undefined || message === p.message) && ed25519.verify(bytes(p.signature), new TextEncoder().encode(message), bytes(p.signer), { zip215: false });
  } catch {
    sigOk = false;
  }
  steps.push({ ok: sigOk, title: t('The signature is valid'), detail: t('Ed25519 signature by key {key}… over the message naming fid {fid}, this hash and {when}.', { key: String(p.signer).slice(0, 14), fid: p.fid, when: new Date(p.signedAt).toLocaleString() }) });
  // 3. the key belongs to the curator (asked straight from the public nodes, not TabbyCats)
  const curatorOk = L.curator?.fid === p.fid;
  let keyOk = false;
  let where = '';
  let link = '';
  try {
    const r = await fetch(`${FARCASTER}/v1/onChainSignersByFid?fid=${p.fid}`);
    if (r.ok) {
      let state = null;
      for (const e of (await r.json())?.events ?? []) if (String(e?.signerEventBody?.key ?? '').toLowerCase() === String(p.signer).toLowerCase()) state = e.signerEventBody.eventType;
      if (state === 'SIGNER_EVENT_TYPE_ADD') (keyOk = true), (where = t("Confirmed by Farcaster's onchain key registry, not by TabbyCats.")), (link = `${FARCASTER}/v1/onChainSignersByFid?fid=${p.fid}`);
    }
  } catch {
    /* try Hypersnap */
  }
  if (!keyOk) {
    const url = `${HYPERSNAP}/v1/signer?fid=${p.fid}&signer=${p.signer}`;
    try {
      if ((await fetch(url)).ok) (keyOk = true), (where = t('Confirmed by a public Hypersnap node, not by TabbyCats.')), (link = url);
    } catch {
      /* not found */
    }
  }
  steps.push({
    ok: keyOk && curatorOk,
    title: keyOk ? t('The key belongs to fid {fid}', { fid: p.fid }) : t("The key isn't (or is no longer) fid {fid}'s", { fid: p.fid }),
    detail: !curatorOk ? t('The list credits fid {credited}, but fid {fid} signed it.', { credited: String(L.curator?.fid), fid: p.fid }) : keyOk ? where : t('Neither Farcaster nor Hypersnap lists this key for the account. It may have been removed since signing.'),
    ...(link ? { link: { href: link, label: t('See the record') } } : {}),
  });
  return steps;
}

export default function VerifyPage() {
  const given = new URLSearchParams(location.search).get('list') ?? '';
  const [link, setLink] = useState(given);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [list, setList] = useState<any>(null);
  // Some apps' lists name the curator by fid only: look up their username to show
  const [looked, setLooked] = useState<string | null>(null);
  const cur = list?.curator;
  useEffect(() => {
    setLooked(null);
    if (!cur?.fid || cur.username) return;
    let live = true;
    getProfile(cur.network === 'hypersnap' ? 'hypersnap' : 'farcaster', Number(cur.fid))
      .then((p) => live && setLooked(p.username ?? null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [cur?.fid, cur?.username, cur?.network]);
  const curatorName = cur ? (cur.username ?? looked ? `@${cur.username ?? looked}` : `fid ${cur.fid}`) : '';
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [error, setError] = useState('');
  const run = async (href: string) => {
    setError('');
    setSteps(null);
    setList(null);
    if (!href.trim()) return;
    try {
      // A bare id, a TabbyCats link, or any app's list link
      const target = /^[A-Za-z0-9]{8}$/.test(href.trim()) ? `https://tabbycats.party/f/${href.trim()}` : href.trim();
      const r = await fetch(`/api/lists/import?as=published&url=${encodeURIComponent(target)}`, { cache: 'no-store' });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || t("Couldn't read that list"));
      setList({ ...d, _link: target });
      setSteps(await check(d));
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    if (given) void run(given);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const all = steps && steps.every((s) => s.ok);
  return (
    <main className="verify-page">
      <a className="verify-home" href="/">
        🐾 TabbyCats
      </a>
      <h1>{t('Verify a list')}</h1>
      <p className="verify-lead">{t("Check who made a list, and that it hasn't been changed since they signed it. The checks run here, in your browser, against the public Farcaster and Hypersnap records.")}</p>
      <form
        className="verify-form"
        onSubmit={(e) => {
          e.preventDefault();
          history.replaceState(null, '', `/verify?list=${encodeURIComponent(link.trim())}`);
          void run(link);
        }}
      >
        <input value={link} onChange={(e) => setLink(e.target.value)} placeholder={t('Paste a list link')} aria-label={t('List link')} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        <button className="btn">{t('Verify')}</button>
      </form>
      {error && <p className="error">{error}</p>}
      {list && (
        <section className="verify-card">
          <h2>
            {list.emoji} {list.name}
          </h2>
          <p className="hint">
            {t('{n} accounts', { n: list.accounts?.length ?? 0 })}{list.revision ? t(' · revision {n}', { n: list.revision }) : ''}{list.curator ? t(' · by {name}', { name: curatorName }) : ''}
            {list.proof?.keyOn ? (list.proof.keyOn === 'farcaster' ? t(' · signed with a ⛩️ Farcaster key') : t(' · signed with a 🫰 Hypersnap key')) : ''}
          </p>
          {all !== null && <p className={all ? 'verify-verdict ok' : 'verify-verdict no'}>{all ? t('✓ Verified: Signed by its curator, unchanged since') : t('✗ Not verified')}</p>}
          <ol className="verify-steps">
            {(steps ?? []).map((s) => (
              <li key={s.title} className={s.ok ? 'ok' : 'no'}>
                <b>
                  {s.ok ? '✓' : '✗'} {s.title}
                </b>
                <span>{s.detail}</span>
                {s.link && (
                  <a href={s.link.href} target="_blank" rel="noreferrer noopener">
                    {s.link.label} ↗
                  </a>
                )}
              </li>
            ))}
          </ol>
          <p className="verify-raw">
            <a href={list._link?.match(/\.json/) ? list._link : /tabbycats\.party\/f\//.test(list._link) ? `${list._link}.json` : list._link} target="_blank" rel="noreferrer noopener">
              {t("The list's raw data ↗")}
            </a>
          </p>
        </section>
      )}
      <p className="verify-foot">
        {locale === 'en' ? (
          <>
            Don't want to trust this page either? Do the same checks yourself: <a href={README}>how to verify a list</a>.
          </>
        ) : (
          <>
            {t("Don't want to trust this page either? Do the same checks yourself:")} <a href={README}>{t('how to verify a list')}</a>
          </>
        )}
      </p>
    </main>
  );
}
