// ActVox fork: the frame of the admin. Desktop has a sidebar. A phone has a slim
// capsule at the top, a floating tab bar at the bottom and a "More" sheet.
import { useState, type ReactNode } from 'react';
import { Dialog } from './Dialog';
import { Icon, type IconName } from './icons';
import { SignOutConfirm } from './ConfirmSheet';
import { ThemeToggle } from './ThemeToggle';

const titles: Record<string, string> = {
  dashboard: 'Dashboard', agents: 'Agents', log: 'Request log', jobs: 'Jobs', calibration: 'Calibration', 'sign-in': 'Sign-in', 'oauth-consent': 'Approve client access',
};
const tabs: { page: string; label: string; icon: IconName }[] = [
  { page: 'dashboard', label: 'Dashboard', icon: 'dashboard' }, { page: 'agents', label: 'Agents', icon: 'agents' },
  { page: 'log', label: 'Log', icon: 'log' }, { page: 'jobs', label: 'Jobs', icon: 'jobs' },
];
const more = ['calibration', 'sign-in'];

export function BrandMark() {
  return <><img src="/admin/brand/logo-black.png" className="logo-light" alt="" /><img src="/admin/brand/logo-white.png" className="logo-dark" alt="" /></>;
}

export function Shell({ page, onSignedOut, children }: { page: string; onSignedOut: () => void; children: ReactNode }) {
  const [moreOpen, setMoreOpen] = useState(false); const [signOut, setSignOut] = useState(false);
  const deciding = page === 'oauth-consent'; // One decision on screen: no way out of it but Approve, Deny or Back.
  const link = (target: string, label: ReactNode, className: string) => <a key={target} href={`#${target}`} className={className} aria-current={page === target ? 'page' : undefined}>{label}</a>;
  return <div className={`app${deciding ? ' is-deciding' : ''}`}>
    <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>Skip to main content</a>
    <nav className="sidebar" aria-label="Team brain">
      <div className="sidebar-logo"><BrandMark /><div>ActVox<small>Team brain</small></div></div>
      <div className="sidebar-nav">{[...tabs.map(tab => tab.page), ...more].map(target => link(target, titles[target], 'nav-item'))}</div>
      <div className="sidebar-foot"><ThemeToggle /><button type="button" className="nav-item" onClick={() => setSignOut(true)}>Sign out everywhere</button></div>
    </nav>
    <div className="phone-head" aria-hidden="true"><BrandMark /><span>{titles[page]}</span></div>
    <main className="main" id="main-content" tabIndex={-1}>{children}</main>
    {!deciding && <nav className="tabbar" aria-label="Pages">
      {tabs.map(tab => link(tab.page, <><Icon name={tab.icon} size={22} /><span>{tab.label}</span></>, 'tab-item'))}
      <button type="button" className={`tab-item${more.includes(page) ? ' is-current' : ''}`} aria-haspopup="dialog" onClick={() => setMoreOpen(true)}><Icon name="more" size={22} /><span>More</span></button>
    </nav>}
    {moreOpen && <Dialog title="More" titleId="more-title" onClose={() => setMoreOpen(false)} size="small">
      <div className="menu-list">
        {more.map(target => <a key={target} href={`#${target}`} className="menu-row" aria-current={page === target ? 'page' : undefined} onClick={() => setMoreOpen(false)}>{titles[target]}</a>)}
        <ThemeToggle className="menu-row" />
        <button type="button" className="menu-row" onClick={() => { setMoreOpen(false); setSignOut(true); }}>Sign out everywhere</button>
      </div>
    </Dialog>}
    {signOut && <SignOutConfirm onClose={() => setSignOut(false)} onDone={() => { setSignOut(false); onSignedOut(); }} />}
  </div>;
}
