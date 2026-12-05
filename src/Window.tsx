// Every pop-up window in TabbyCats: the dimmed background, the × button, the order windows stack in, and
// Escape. One place, so they all behave the same:
// - The newest window is on top (useLayer), and only the top one answers Escape.
// - Escape steps back when the window has somewhere to go back to (threads, profiles, channels), otherwise
//   closes. It listens late (bubbling), so a control inside that uses Escape itself (the @ suggestions,
//   a picker) gets it first and the window stays open.
// - A click on the background closes it, unless the window says not to (e.g. New tab once you've typed).
import { type ReactNode, useEffect, useRef } from 'react';
import { useLayer } from './layers';
import { t } from './i18n';

/** Handlers for a background that closes its pop-up when clicked. Only a click that also *started* on the
 *  background counts: pressing inside (resizing the composer, selecting text, dragging a video's scrubber)
 *  and letting go outside isn't a click out. */
export function backdropHandlers(onClose: () => void, stop = false) {
  type Ev = { target: EventTarget; currentTarget: EventTarget & HTMLElement; stopPropagation: () => void };
  return {
    // remembered on the element itself, so a redraw between press and release doesn't forget it
    onPointerDown: (e: Ev) => {
      e.currentTarget.dataset.downHere = e.target === e.currentTarget ? '1' : '';
    },
    onClick: (e: Ev) => {
      if (stop) e.stopPropagation();
      const ok = e.currentTarget.dataset.downHere === '1' && e.target === e.currentTarget;
      e.currentTarget.dataset.downHere = '';
      if (ok) onClose();
    },
  };
}

export function Window({
  label,
  className = '',
  onClose,
  onBack,
  behind,
  closeOnBackdrop = true,
  closeButton = true,
  children,
}: {
  label: string;
  className?: string;
  onClose: () => void;
  onBack?: () => void;
  behind?: boolean; // another window is showing over it: stay loaded, out of sight
  closeOnBackdrop?: boolean;
  closeButton?: boolean; // false when the window draws its own (e.g. in its header)
  children: ReactNode;
}) {
  const layer = useLayer();
  const close = useRef(onClose); // callers often pass a new function each render
  close.current = onClose;
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !layer.isTop()) return;
      e.preventDefault();
      (back.current ?? close.current)();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [layer]);
  return (
    <div className="modal-backdrop" style={{ zIndex: layer.z, display: behind ? 'none' : undefined }} {...(closeOnBackdrop ? backdropHandlers(onClose) : {})}>
      <div className={`modal ${className}`.trim()} role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        {closeButton && (
          <button className="modal-close" aria-label={t('Close')} onClick={onClose}>
            ×
          </button>
        )}
        {children}
      </div>
    </div>
  );
}
