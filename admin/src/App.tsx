import React, { useState, useEffect } from 'react';
import { LoginPage } from './pages/Login';
import { DashboardPage } from './pages/Dashboard';
import { AgentsPage } from './pages/Agents';
import { RequestLogPage } from './pages/RequestLog';
import { CalibrationPage } from './pages/Calibration';
import { JobsWatchPage } from './pages/JobsWatch';
import { OAuthConsentPage } from './pages/OAuthConsent';
import { pendingOAuthRequest } from './lib/oauth-request';
import { PasskeyHint, SignInPage } from './pages/SignIn';
import { Shell } from './components/Shell';
import { takeReturnPage } from './lib/passkeys';

type Page = 'login' | 'dashboard' | 'agents' | 'log' | 'calibration' | 'jobs' | 'sign-in' | 'oauth-consent';

function getPage(): Page {
  const hash = window.location.hash.replace('#', '') || 'dashboard';
  if (pendingOAuthRequest() && hash === 'dashboard') return 'oauth-consent';
  if (['login', 'dashboard', 'agents', 'log', 'calibration', 'jobs', 'sign-in', 'oauth-consent'].includes(hash)) return hash as Page;
  return 'dashboard';
}

export function App() {
  const [page, setPage] = useState<Page>(getPage);

  useEffect(() => {
    const onHash = () => setPage(getPage());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Every page starts at its top. The browser keeps the scroll position of the page before.
  useEffect(() => { window.scrollTo(0, 0); }, [page]);

  const navigate = (p: Page) => {
    window.location.hash = p;
    setPage(p);
  };

  if (page === 'login') {
    return <LoginPage onLogin={() => navigate(pendingOAuthRequest() ? 'oauth-consent' : takeReturnPage() ?? 'dashboard')} />;
  }

  return (
    <Shell page={page} onSignedOut={() => navigate('login')}>
        {page === 'dashboard' && <DashboardPage notice={<PasskeyHint />} />}
        {page === 'agents' && <AgentsPage />}
        {page === 'log' && <RequestLogPage />}
        {page === 'calibration' && <CalibrationPage />}
        {page === 'jobs' && <JobsWatchPage />}
        {page === 'sign-in' && <SignInPage />}
        {page === 'oauth-consent' && <OAuthConsentPage />}
    </Shell>
  );
}
