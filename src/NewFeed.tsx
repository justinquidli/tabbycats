// "New feed": one dialog to set up a feed before it goes on the board. The form is on the left
// (what's in it first, then how it looks), and a live preview of the feed is on the right, so
// you see exactly what you'll get. On phones the preview sits under the form.
import { useEffect, useRef, useState } from 'react';
import { locale, t } from './i18n';
import { useWrite } from './account';
import { minusWords, plusWords } from './keywords';
import { ColumnView, EmojiField, HandleForm, MemberEditor, OnlyWords, WordsEditor, about, graphNetwork } from './Column';
import { SOURCES, type Source } from './sources';
import { type Column, LINKCAST_ICON } from './store';
import { Window } from './Window';

const TITLES: Record<Column['kind'], string> = {
  all: 'Straight from Tap',
  following: 'Following',
  notifications: 'Notifications',
  favorites: 'Favorites',
  cats: 'Cats',
  list: 'List',
  channel: 'Channel',
  keywords: 'Keyword feed',
  links: 'Linkcast',
  strays: 'Strays',
};

const autoName = (words: string[]) =>
  (plusWords(words).join(', ') || (minusWords(words).length ? t('Without {words}', { words: minusWords(words).join(', ') }) : '')).slice(0, 60) || 'Keywords';

interface Props {
  initial: Column;
  muted: Set<string>;
  onMute: (fid: number, username?: string) => void;
  onCreate: (col: Column) => void;
  onCancel: () => void;
}

export function NewFeed({ initial, muted, onMute, onCreate, onCancel }: Props) {
  const [col, setCol] = useState(initial);
  const [named, setNamed] = useState(initial.kind !== 'keywords' || !!initial.words?.length); // keep auto-naming keyword feeds until you type a name
  const [problem, setProblem] = useState('');
  const what = useRef<HTMLDivElement>(null);
  const { accounts, signIn } = useWrite();
  const signedIn = !!(accounts.farcaster ?? accounts.hypersnap);
  const whose = col.kind === 'following' || col.kind === 'favorites' || col.kind === 'notifications';

  const change = (patch: Partial<Column>) => {
    setProblem('');
    setCol((c) => {
      const next = { ...c, ...patch };
      if (c.kind === 'keywords' && patch.words && !named) next.name = autoName(patch.words);
      return next;
    });
  };

  const missing =
    col.kind === 'list' && !(col.members ?? []).length
      ? t('Add at least one account first.')
      : col.kind === 'keywords' && !(col.words ?? []).length
        ? t('Add at least one word or hashtag first.')
        : whose && !col.handle && !signedIn
          ? t('Pick an account first, or sign in to use your own.')
          : '';
  const create = () => {
    if (!missing) return onCreate({ ...col, name: col.name.trim() || TITLES[col.kind] });
    setProblem(missing);
    what.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    what.current?.querySelector('input')?.focus();
  };

  // Closing by accident shouldn't lose what you've picked: outside clicks only close an untouched dialog
  const touched = col !== initial;

  const handleLabel = t(col.kind === 'following' ? 'Whose follows' : col.kind === 'favorites' ? 'Whose likes' : 'Whose notifications');
  return (
    <Window label={t('New {kind}', { kind: t(TITLES[col.kind]) })} className="new-feed" onClose={onCancel} closeOnBackdrop={!touched}>
        <header className="nf-head">
          <span className="nf-icon" aria-hidden>
            {col.kind === 'channel' && col.channel?.image ? (
              <img src={col.channel.image} alt="" referrerPolicy="no-referrer" />
            ) : col.kind === 'links' ? (
              <img src={LINKCAST_ICON} alt="" referrerPolicy="no-referrer" />
            ) : (
              col.emoji
            )}
          </span>
          <div>
            <h2>{t('New tab')} · {col.kind === 'channel' ? `/${col.channel?.id}` : t(TITLES[col.kind])}</h2>
            <p>{about(col)}</p>
          </div>
        </header>

        <div className="nf-body">
          <div className="nf-form">
            {(col.kind === 'list' || col.kind === 'keywords' || whose) && (
              <section className={problem ? 'nf-what nf-needs' : 'nf-what'} ref={what}>
                {col.kind === 'list' && <MemberEditor source={col.source} col={col} onChange={change} />}
                {col.kind === 'list' && <OnlyWords col={col} onChange={change} />}
                {/* from Straight from Tap's "Make a filtered tab" (🧹): suggest minus words */}
                {col.kind === 'keywords' && <WordsEditor words={col.words ?? []} onChange={(words) => change({ words })} autoFocus={!col.words?.length} placeholder={initial.emoji === '🧹' ? t('e.g. -airdrop, -claim') : undefined} />}
                {whose && (
                  <div className="field">
                    <label>{handleLabel}</label>
                    <HandleForm initial={col.handle} label={col.handle ? t('Change') : t('Use')} onSubmit={(h) => change({ handle: h })} network={graphNetwork(col.source)} />
                    <p className="hint">
                      {col.handle ? (
                        <>
                          {t('Showing @{handle}.', { handle: col.handle })}{' '}
                          {signedIn && (
                            <button className="link" onClick={() => change({ handle: undefined })}>
                              {t('Use mine instead')}
                            </button>
                          )}
                        </>
                      ) : signedIn ? (
                        t('Yours, since you’re signed in. Pick any other account to see theirs.')
                      ) : (
                        <>
                          <button className="link" onClick={() => signIn(undefined, 'personal')}>
                            {t('Sign in')}
                          </button>{' '}
                          {t('to use your own, or pick any account.')}
                        </>
                      )}
                    </p>
                  </div>
                )}
                {problem && <p className="nf-problem">{problem}</p>}
              </section>
            )}

            <div className="field">
              <label htmlFor="nf-name">{t('Name')}</label>
              <input
                id="nf-name"
                value={col.name}
                maxLength={60}
                onChange={(e) => {
                  setNamed(true);
                  change({ name: e.target.value });
                }}
              />
            </div>
            <EmojiField value={col.emoji} onChange={(emoji) => change({ emoji })} />
            {(col.kind === 'list' || col.kind === 'keywords') && (
              <div className="field">
                <label htmlFor="nf-desc">{t('Description')}</label>
                <textarea
                  id="nf-desc"
                  className="feed-description"
                  value={col.description ?? ''}
                  maxLength={200}
                  rows={2}
                  placeholder={t("What's this feed about? Shown when you share it.")}
                  onChange={(e) => change({ description: e.target.value })}
                />
              </div>
            )}
            <div className="field">
              <label>{locale === 'en' ? 'Show casts from' : t('Networks')}</label>
              <div className="switch small source-switch" role="radiogroup" aria-label={t('Which casts')}>
                {(['combined', 'farcaster', 'hypersnap'] as Source[]).map((s) => (
                  <button key={s} role="radio" aria-checked={s === col.source} className={s === col.source ? 'on' : ''} title={t(SOURCES[s].about)} onClick={() => change({ source: s })}>
                    {t(SOURCES[s].label)}
                  </button>
                ))}
              </div>
              <p className="hint">{t(SOURCES[col.source].about)}</p>
            </div>
            <label className="check">
              <input type="checkbox" checked={!!col.hideReplies} onChange={(e) => change({ hideReplies: e.target.checked })} />
              {t('Hide replies')}
            </label>
          </div>

          <div className="nf-preview" aria-label={t('Preview')}>
            <div className="nf-preview-label">{t('Preview')}</div>
            <ColumnView
              preview
              col={col}
              index={0}
              count={1}
              justAdded={false}
              muted={muted}
              onMute={onMute}
              onChange={change}
              onRemove={() => {}}
              onMove={() => {}}
            />
          </div>
        </div>

        <footer className="nf-actions">
          <button className="btn-quiet" onClick={onCancel}>
            {t('Cancel')}
          </button>
          <button className="btn" onClick={create}>
            {t('Add to board')}
          </button>
        </footer>
    </Window>
  );
}
