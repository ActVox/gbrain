// ActVox fork: iOS draws the on-screen keyboard over the page and does not make
// the page smaller. This keeps the height of the covered part in --keyboard, so
// a bottom sheet can stand above the keyboard.
export function watchKeyboard(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  const root = document.documentElement;
  const measure = () => {
    const covered = viewport.scale > 1.01 ? 0 : Math.max(0, Math.round(window.innerHeight - viewport.height - viewport.offsetTop));
    root.style.setProperty('--keyboard', `${covered > 80 ? covered : 0}px`);
    // The keyboard covers the home indicator, so its safe area is not needed then.
    if (covered > 80) root.style.setProperty('--safe-bottom', '0px'); else root.style.removeProperty('--safe-bottom');
  };
  measure();
  viewport.addEventListener('resize', measure); viewport.addEventListener('scroll', measure);
  return () => {
    viewport.removeEventListener('resize', measure); viewport.removeEventListener('scroll', measure);
    root.style.removeProperty('--keyboard'); root.style.removeProperty('--safe-bottom');
  };
}
