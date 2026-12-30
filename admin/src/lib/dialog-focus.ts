// ActVox fork: the keyboard focus of the open dialogs. The focus stays inside the
// dialog on top. If the focused control goes away or is disabled during a request,
// the dialog takes the focus and gives it back when the control works again.
const open: HTMLElement[] = [];
const CONTROLS = 'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], summary, [tabindex="0"]';

const focused = () => document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
const usable = (element: HTMLElement | null): element is HTMLElement => !!element?.isConnected && !element.matches(':disabled') && element.getClientRects().length > 0;
/** On a touch screen, focus in a field opens the keyboard. Only a tap may do that. */
const opensKeyboard = (element: HTMLElement) => element.matches('input:not([type="checkbox"]), textarea') && matchMedia('(pointer: coarse)').matches;

export function holdFocus(panel: HTMLElement, opener: HTMLElement | null, onEscape: () => void): () => void {
  // If this dialog replaced another one, its opener was a control of that dialog and is gone. The
  // first dialog has given the focus back by now, so the control that opened it is the opener of both.
  const back = opener?.isConnected ? opener : focused();
  const onTop = () => open[open.length - 1] === panel;
  let last: HTMLElement | null = null; // The last focused control of this dialog.
  let parked = false; // True while the panel holds the focus for `last`.
  open.push(panel);
  (panel.querySelector<HTMLElement>('[data-autofocus]') ?? panel).focus();
  if (focused() !== panel) last = focused();

  const remember = (event: FocusEvent) => { if (event.target !== panel) { last = event.target as HTMLElement; parked = false; } };
  const settle = () => {
    if (!onTop() || !last) return;
    const active = focused();
    if (parked) { if (active === panel && usable(last) && !opensKeyboard(last)) last.focus({ preventScroll: true }); }
    else if (!usable(last) && (active === null || active === last)) { parked = true; panel.focus({ preventScroll: true }); }
  };
  const changes = new MutationObserver(settle);
  changes.observe(panel, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] });

  // On the document: the keys must work also when the focus is not in the dialog.
  const keydown = (event: KeyboardEvent) => {
    if (!onTop() || event.defaultPrevented) return; // An open list in the dialog handles its own Escape.
    if (event.key === 'Escape') { event.preventDefault(); onEscape(); }
    if (event.key !== 'Tab') return;
    const controls = [...panel.querySelectorAll<HTMLElement>(CONTROLS)].filter(control => control.getClientRects().length > 0 && !control.closest('fieldset:disabled'));
    // Safari moves only between fields and then leaves the dialog. So the next control is chosen here, in every browser.
    const from = focused(); const inside = from && from !== panel && panel.contains(from) ? from : null;
    const order = event.shiftKey ? controls.reverse() : controls;
    const side = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
    event.preventDefault();
    ((inside && order.find(control => inside.compareDocumentPosition(control) & side)) ?? order[0] ?? panel).focus();
  };
  panel.addEventListener('focusin', remember);
  document.addEventListener('keydown', keydown);
  return () => {
    changes.disconnect();
    panel.removeEventListener('focusin', remember);
    document.removeEventListener('keydown', keydown);
    open.splice(open.indexOf(panel), 1);
    (back?.isConnected ? back : document.getElementById('main-content'))?.focus({ preventScroll: true });
  };
}

/** After a list loads again, the row that had the focus can be gone. Then the page takes the focus. */
export function keepFocusOnPage(): void {
  requestAnimationFrame(() => { if (!focused() && !open.length) document.getElementById('main-content')?.focus({ preventScroll: true }); });
}
