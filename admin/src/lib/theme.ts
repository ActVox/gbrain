// ActVox fork: one theme store. The attribute is set when this module loads, so
// every page has the right theme, also when no theme control is on screen.
import { useSyncExternalStore } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'gbrain-admin-theme';
const listeners = new Set<() => void>();

function saved(): Theme | undefined {
  try { const value = localStorage.getItem(KEY); return value === 'light' || value === 'dark' ? value : undefined; }
  catch { return undefined; } // Storage can be disabled; the control still works.
}
const system = matchMedia('(prefers-color-scheme: dark)');
let current: Theme = saved() ?? (system.matches ? 'dark' : 'light');

function apply() {
  document.documentElement.dataset.theme = current;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', current === 'dark' ? '#1d1817' : '#ffffff');
}
apply();
system.addEventListener('change', event => { if (!saved()) { current = event.matches ? 'dark' : 'light'; apply(); listeners.forEach(notify => notify()); } });

export function setTheme(theme: Theme) {
  current = theme;
  try { localStorage.setItem(KEY, theme); } catch { /* Optional preference. */ }
  apply();
  listeners.forEach(notify => notify());
}
export function useTheme(): Theme {
  return useSyncExternalStore(notify => { listeners.add(notify); return () => { listeners.delete(notify); }; }, () => current);
}
