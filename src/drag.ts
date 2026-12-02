import { type RefObject, useEffect, useRef } from 'react';

// Drag a tab by its header to move it (mouse and trackpad; phones keep the ‹ › arrows, since a drag
// there looks like the sideways swipe between tabs). The tab follows the pointer, the others slide
// aside to show where it lands, the board scrolls near its edges, and Escape puts it back.
// The new order is saved once, on drop.
const START_PX = 6; // a click on the header stays a click until the pointer really moves
const EDGE_PX = 80; // how close to the board's edge before it scrolls
const SKIP = 'button, a, input, select, textarea, [contenteditable], .net-icons';

export function useColumnDrag(board: RefObject<HTMLElement | null>, onDrop: (from: number, to: number) => void) {
  const drop = useRef(onDrop);
  drop.current = onDrop;
  useEffect(() => {
    let cleanup: (() => void) | null = null;

    // Listens on the page, so it works whenever the board is there (it isn't on the welcome screen)
    const onDown = (e: PointerEvent) => {
      const el = board.current;
      if (!el || e.pointerType !== 'mouse' || e.button !== 0) return;
      const target = e.target as HTMLElement;
      const head = target.closest('.col-head');
      if (!head || target.closest(SKIP)) return;
      const col = head.closest('.column') as HTMLElement | null;
      if (!col || col.classList.contains('add-column') || col.parentElement !== el) return;
      const cols = () => [...el.querySelectorAll<HTMLElement>(':scope > .column:not(.add-column)')];
      const from = cols().indexOf(col);
      if (from < 0) return;

      const startX = e.clientX;
      let startScroll = el.scrollLeft;
      let dragging = false;
      let to = from;
      let pointerX = e.clientX;
      let frame = 0;
      let rects: DOMRect[] = [];
      let step = 0;

      const layout = () => {
        const dx = pointerX - startX + (el.scrollLeft - startScroll);
        col.style.transform = `translateX(${dx}px)`;
        // Where would it land? Compare the dragged tab's middle with the others' (all measured on the
        // board as it was when the drag began, so scrolling during the drag doesn't skew it)
        const mid = rects[from].left + rects[from].width / 2 + dx;
        let next = from;
        cols().forEach((_c, i) => {
          if (i === from) return;
          const m = rects[i].left + rects[i].width / 2;
          if (i < from && mid < m) next = Math.min(next, i);
          if (i > from && mid > m) next = Math.max(next, i);
        });
        to = next;
        cols().forEach((c, i) => {
          if (i === from) return;
          const shift = from < to && i > from && i <= to ? -step : from > to && i < from && i >= to ? step : 0;
          c.style.transform = shift ? `translateX(${shift}px)` : '';
        });
      };
      const tick = () => {
        // Near an edge: scroll the board, and keep the tab under the pointer
        const box = el.getBoundingClientRect();
        const speed = pointerX < box.left + EDGE_PX ? -(box.left + EDGE_PX - pointerX) / 4 : pointerX > box.right - EDGE_PX ? (pointerX - (box.right - EDGE_PX)) / 4 : 0;
        if (speed) el.scrollLeft += speed;
        layout();
        frame = requestAnimationFrame(tick);
      };
      const begin = () => {
        dragging = true;
        startScroll = el.scrollLeft;
        // Measure from where the tabs sit right now (the board's own scroll is added as it changes)
        rects = cols().map((c) => {
          const r = c.getBoundingClientRect();
          return new DOMRect(r.left, r.top, r.width, r.height);
        });
        const gap = parseFloat(getComputedStyle(el).columnGap) || 14;
        step = rects[from].width + gap;
        el.classList.add('reordering');
        col.classList.add('dragging');
        document.body.style.userSelect = 'none';
        frame = requestAnimationFrame(tick);
      };
      const finish = (commit: boolean) => {
        cancelAnimationFrame(frame);
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        window.removeEventListener('keydown', onKey, true);
        document.body.style.userSelect = '';
        cleanup = null;
        if (!dragging) return;
        for (const c of cols()) c.style.transform = '';
        col.classList.remove('dragging');
        el.classList.remove('reordering');
        if (commit && to !== from) drop.current(from, to);
        // A drag that ends over the header shouldn't also count as a click on it
        // (only the click that comes right with this release: disarmed straight after, so it can't eat a later one)
        if (commit) {
          const swallow = (ev: MouseEvent) => ev.stopPropagation();
          window.addEventListener('click', swallow, { capture: true, once: true });
          setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
        }
      };
      const onMove = (ev: PointerEvent) => {
        pointerX = ev.clientX;
        if (!dragging && Math.abs(ev.clientX - startX) > START_PX) begin();
      };
      const onUp = () => finish(true);
      const onCancel = () => finish(false);
      const onKey = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !dragging) return;
        ev.stopImmediatePropagation();
        finish(false);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      window.addEventListener('keydown', onKey, true);
      cleanup = () => finish(false);
    };

    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      cleanup?.();
    };
  }, [board]);
}
