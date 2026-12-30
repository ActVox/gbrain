import { setTheme, useTheme } from '../lib/theme';

export function ThemeToggle({ className = 'nav-item' }: { className?: string }) {
  const next = useTheme() === 'dark' ? 'light' : 'dark';
  return <button className={className} type="button" aria-label={`Switch to ${next} theme`} onClick={() => setTheme(next)}>
    {next === 'light' ? 'Light theme' : 'Dark theme'}
  </button>;
}
