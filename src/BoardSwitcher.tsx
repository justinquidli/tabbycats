// Several boards (boards.ts): the switcher beside the logo (only once there's a second board), the
// window to rename or delete them, the "New board" line in Create a new tab, and the Notifications of
// boards you're not on, running out of sight so their mentions and replies still reach you.
import { useEffect, useRef, useState } from 'react';
import { t } from './i18n';
import { MAX_BOARDS, openBoard, tabCount } from './boards';
import type { AppState, BoardMeta } from './store';
import type { Accounts } from './account';
import { Notifications } from './Notifications';
import { Window } from './Window';

/** Has a board you're not on had a reply or mention since you left it? */
export const boardHasNew = (b: BoardMeta, latest: Record<string, number>) => (latest[b.id] ?? 0) > (b.seen ?? 0);

export function BoardSwitcher({
  state,
  latest,
  onSwitch,
  onNew,
  onManage,
}: {
  state: AppState;
  latest: Record<string, number>;
  onSwitch: (id: string) => void;
  onNew: (name: string) => void;
  onManage: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  const current = openBoard(state)!;
  const others = state.boards!.filter((b) => b.id !== current.id);
  const anyNew = others.some((b) => boardHasNew(b, latest));
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const close = () => {
    setOpen(false);
    setNaming(false);
    setName('');
  };
  return (
    <div className="board-switch" ref={ref}>
      <button className="btn-quiet small board-switch-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} title={t('Your boards')}>
        <span className="board-emoji">{current.emoji}</span>
        <span className="board-name">{current.name}</span>
        <span aria-hidden="true">▾</span>
        {anyNew && <span className="board-dot" aria-label={t('New replies on another board')} />}
      </button>
      {open && (
        <div className="board-menu" role="menu">
          {state.boards!.map((b) => (
            <button
              key={b.id}
              role="menuitem"
              className={b.id === current.id ? 'on' : ''}
              aria-current={b.id === current.id ? 'true' : undefined}
              onClick={() => {
                close();
                if (b.id !== current.id) onSwitch(b.id);
              }}
            >
              <span className="board-emoji">{b.emoji}</span>
              <span className="board-name">{b.name}</span>
              {b.id !== current.id && boardHasNew(b, latest) && <span className="board-dot" aria-label={t('New replies')} />}
              <small>{t(tabCount(state, b) === 1 ? '{n} tab' : '{n} tabs', { n: tabCount(state, b) })}</small>
            </button>
          ))}
          <hr />
          {naming ? (
            <form
              className="board-name-form"
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim()) return;
                onNew(name.trim());
                close();
              }}
            >
              <input autoFocus value={name} maxLength={40} placeholder={t('Board name, like Art')} onChange={(e) => setName(e.target.value)} aria-label={t('Board name')} />
              <button className="btn small" disabled={!name.trim()}>
                {t('Add')}
              </button>
            </form>
          ) : (
            state.boards!.length < MAX_BOARDS && (
              <button role="menuitem" className="board-act" onClick={() => setNaming(true)}>
                {t('＋ New board')}
              </button>
            )
          )}
          <button
            role="menuitem"
            className="board-act"
            onClick={() => {
              close();
              onManage();
            }}
          >
            {t('✏️ Rename or delete')}
          </button>
        </div>
      )}
    </div>
  );
}

/** Rename a board, change its emoji, or delete it (with its tabs) */
export function BoardsWindow({
  state,
  onRename,
  onDelete,
  onClose,
}: {
  state: AppState;
  onRename: (id: string, name: string, emoji: string) => void;
  onDelete: (id: string) => void;
  onClose: () => void;
}) {
  const boards = state.boards ?? [];
  return (
    <Window label={t('Your boards')} className="boards-window" onClose={onClose}>
      <h2>{t('Your boards')}</h2>
      <div className="boards-edit">
        {boards.map((b) => (
          <div key={b.id} className="board-row">
            <input className="board-emoji-input" defaultValue={b.emoji} maxLength={8} aria-label={t('Emoji for {name}', { name: b.name })} onBlur={(e) => onRename(b.id, b.name, e.target.value)} />
            <input className="board-name-input" defaultValue={b.name} maxLength={40} aria-label={t('Name of {name}', { name: b.name })} onBlur={(e) => onRename(b.id, e.target.value, b.emoji)} />
            <button
              className="btn-danger small"
              onClick={() => {
                const n = tabCount(state, b);
                const ask = n === 0 ? t('Delete the "{name}" board?', { name: b.name }) : t(n === 1 ? 'Delete the "{name}" board and its {n} tab?' : 'Delete the "{name}" board and its {n} tabs?', { name: b.name, n });
                if (confirm(ask)) onDelete(b.id);
              }}
            >
              {t('Delete')}
            </button>
          </div>
        ))}
      </div>
      <p className="hint">{t('Down to one board, the board switcher goes away and your tabs show as before.')}</p>
      <div className="shared-actions">
        <button className="btn" onClick={onClose}>
          {t('Done')}
        </button>
      </div>
    </Window>
  );
}

/** "New board" at the bottom of Create a new tab */
export function NewBoardLine({ count, onNew }: { count: number; onNew: (name: string) => void }) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  if (count >= MAX_BOARDS) return null;
  return (
    <>
      <button className="add-move" onClick={() => setNaming(!naming)} aria-expanded={naming}>
        <span>🗂️</span>
        <b>{t('New board')}</b>
        <small>{t('Start a separate set of tabs')}</small>
      </button>
      {naming && (
        <form
          className="add-move-panel board-name-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!name.trim()) return;
            onNew(name.trim());
            setNaming(false);
            setName('');
          }}
        >
          <input autoFocus value={name} maxLength={40} placeholder={t('Board name, like Art')} onChange={(e) => setName(e.target.value)} aria-label={t('Board name')} />
          <button className="btn small" disabled={!name.trim()}>
            {t('Add')}
          </button>
        </form>
      )}
    </>
  );
}

/** The Notifications tabs on boards you're not on, out of sight: only to know when something new arrives */
export function BackgroundNotifications({
  state,
  accounts,
  muted,
  onLatest,
}: {
  state: AppState;
  accounts: Accounts;
  muted: Set<string>;
  onLatest: (board: string, ts: number) => void;
}) {
  const current = openBoard(state);
  const watch = (state.boards ?? [])
    .filter((b) => b.id !== current?.id)
    .flatMap((b) => (b.columns ?? []).filter((c) => c.kind === 'notifications').map((c) => ({ board: b.id, col: c })));
  if (!watch.length) return null;
  return (
    <div hidden aria-hidden="true">
      {watch.map(({ board, col }) => {
        const account = col.source === 'hypersnap' ? accounts.hypersnap ?? accounts.farcaster : accounts.farcaster ?? accounts.hypersnap;
        const handle = col.handle ?? (account ? String(account.fid) : '');
        if (!handle) return null;
        return <Notifications key={col.id} background boardId={board} source={col.source} handle={handle} muted={muted} onMute={() => {}} threads={!!col.threadReplies} stickers={false} onLatest={(ts) => onLatest(board, ts)} />;
      })}
    </div>
  );
}
