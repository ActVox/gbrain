import { useEffect, useRef, useState, type ReactNode } from 'react';
import { holdFocus } from '../lib/dialog-focus';
import { watchKeyboard } from '../lib/keyboard';
import { Icon } from './icons';

/** Modal keyboard behavior shared by registration, delivery, and client details. */
export function Dialog({ title, titleId, children, onClose, busy = false, drawer = false, size = 'normal' }: {
  title: string; titleId: string; children: ReactNode; onClose: () => void; busy?: boolean; drawer?: boolean; size?: 'normal' | 'small';
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const blocked = useRef(busy);
  blocked.current = busy;
  const [previousFocus] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useEffect(watchKeyboard, []);
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    return holdFocus(element, previousFocus, () => { if (!blocked.current) close.current(); });
  }, [previousFocus]);
  return <div className={drawer ? 'drawer-overlay' : 'modal-overlay'} onClick={() => { if (!busy) onClose(); }}>
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-busy={busy} tabIndex={-1}
      className={drawer ? 'drawer' : `modal modal-${size}`} onClick={event => event.stopPropagation()}>
      <div className="dialog-head">
        <h2 id={titleId} className="modal-title">{title}</h2>
        <button type="button" className="icon-btn" aria-label={`Close ${title}`} disabled={busy} onClick={onClose}><Icon name="close" /></button>
      </div>
      <div className="dialog-body">{children}</div>
    </div>
  </div>;
}
