// Several boards: separate sets of tabs (a POIDH board, a board of accounts you track…), switched from the
// top bar. Nobody sees any of this until they make a second board; deleting back down to one puts things
// back exactly as before. The open board's tabs stay in AppState.columns, so every path that adds, edits or
// removes a tab keeps working on the board you're looking at; the other boards rest (nothing loads for them,
// except a Notifications tab, so mentions and replies still reach you).
import type { AppState, BoardMeta, Column } from './store';
import { newId } from './store';
import { t } from './i18n';

export const MAX_BOARDS = 20;
export const hasBoards = (s: AppState) => (s.boards?.length ?? 0) > 1;
export const openBoard = (s: AppState): BoardMeta | undefined => s.boards?.find((b) => b.id === s.board) ?? s.boards?.[0];
/** Every tab, on every board (for moving to another device, counts) */
export const allColumns = (s: AppState): Column[] => [...s.columns, ...(s.boards ?? []).flatMap((b) => (b.id === openBoard(s)?.id ? [] : b.columns ?? []))];
export const tabCount = (s: AppState, b: BoardMeta) => (b.id === openBoard(s)?.id ? s.columns.length : (b.columns ?? []).length);

/** Open another board: the one you're on rests with its tabs, the other's come out */
export function switchBoard(s: AppState, id: string): AppState {
  const from = openBoard(s);
  const to = s.boards?.find((b) => b.id === id);
  if (!from || !to || to.id === from.id) return s;
  const boards = s.boards!.map((b) => (b.id === from.id ? { ...b, columns: s.columns, seen: Date.now() } : b.id === to.id ? { ...b, columns: undefined } : b));
  return { ...s, boards, board: to.id, columns: to.columns ?? [] };
}

/** A new, empty board. The first time, the board you have becomes "Main". Returns the new board's id. */
export function addBoard(s: AppState, name: string, emoji = '🗂️'): { state: AppState; id: string } {
  const boards = s.boards?.length ? s.boards : [{ id: newId(), name: t('Main'), emoji: '🏠' }];
  const id = newId();
  const board: BoardMeta = { id, name: name.trim().slice(0, 40) || t('New board'), emoji: emoji || '🗂️', columns: [] };
  return { state: { ...s, boards: [...boards, board].slice(0, MAX_BOARDS), board: s.board ?? boards[0].id }, id };
}

/** Move one of the open board's tabs to another board (it goes at the end there) */
export function moveTab(s: AppState, colId: string, to: string): AppState {
  const col = s.columns.find((c) => c.id === colId);
  if (!col || !s.boards?.some((b) => b.id === to) || to === openBoard(s)?.id) return s;
  return { ...s, columns: s.columns.filter((c) => c.id !== colId), boards: s.boards.map((b) => (b.id === to ? { ...b, columns: [...(b.columns ?? []), col] } : b)) };
}

/** Put a moved tab back where it was (Undo), on the board it came from, even if you've switched since */
export function unmoveTab(s: AppState, col: Column, index: number, movedTo: string, back: string): AppState {
  if (!s.boards?.some((b) => b.id === movedTo)) return s;
  const without = (cols: Column[] = []) => cols.filter((c) => c.id !== col.id);
  const into = (cols: Column[] = []) => {
    const next = without(cols);
    next.splice(Math.min(index, next.length), 0, col);
    return next;
  };
  const open = openBoard(s)?.id;
  const boards = s.boards.map((b) => (b.id === open ? b : b.id === back ? { ...b, columns: into(b.columns) } : b.id === movedTo ? { ...b, columns: without(b.columns) } : b));
  const columns = open === back ? into(s.columns) : open === movedTo ? without(s.columns) : s.columns;
  return { ...s, boards, columns };
}

export const renameBoard = (s: AppState, id: string, name: string, emoji: string): AppState => ({
  ...s,
  boards: s.boards?.map((b) => (b.id === id ? { ...b, name: name.trim().slice(0, 40) || b.name, emoji: emoji.trim() || b.emoji } : b)),
});

/** Delete a board and its tabs. Down to one board, everything goes back to a single board, as before. */
export function deleteBoard(s: AppState, id: string): AppState {
  if (!s.boards?.some((b) => b.id === id) || s.boards.length < 2) return s;
  let next = s;
  if (openBoard(s)?.id === id) next = switchBoard(s, s.boards.find((b) => b.id !== id)!.id);
  const boards = next.boards!.filter((b) => b.id !== id);
  if (boards.length > 1) return { ...next, boards };
  const { boards: _b, board: _o, ...single } = next;
  void _b;
  void _o;
  return single;
}
