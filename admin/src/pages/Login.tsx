import { useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from '../api';
import { ownerLoginCommand, ownerLoginPrompt, pendingOAuthRequest } from '../lib/oauth-request';
import { browserHasPasskeys, passkeyApi, passkeyProblem, signInWithPasskey } from '../lib/passkeys';
import { BrandMark } from '../components/Shell';
import { Command } from '../components/Copy';

// The bootstrap credential is transient form state only. The server sets an
// HttpOnly session cookie; browser storage never holds the owner credential.
export function LoginPage({ onLogin }: { onLogin: () => void }) {
  const [token, setToken] = useState(''); const [error, setError] = useState('');
  const [loading, setLoading] = useState(false); const [copied, setCopied] = useState('');
  const [copyError, setCopyError] = useState('');
  const [mcpUrl, setMcpUrl] = useState<string>();
  const [discoveryError, setDiscoveryError] = useState(''); const [discoveryAttempt, setDiscoveryAttempt] = useState(0);
  const requestId = pendingOAuthRequest();
  // undefined = not known yet. An older server has no status route; then there is no passkey.
  const [passkey, setPasskey] = useState<boolean | undefined>(() => browserHasPasskeys() ? undefined : false);
  const [others, setOthers] = useState(false); const [passkeyBusy, setPasskeyBusy] = useState(false); const [passkeyError, setPasskeyError] = useState('');
  useEffect(() => {
    if (passkey !== undefined) return;
    let active = true;
    void passkeyApi.status().then(status => { if (active) setPasskey(status.available === true); }).catch(() => { if (active) setPasskey(false); });
    return () => { active = false; };
  }, [passkey]);
  const usePasskey = async () => {
    setPasskeyBusy(true); setPasskeyError('');
    try { await signInWithPasskey(); onLogin(); }
    catch (cause) { setPasskeyError(passkeyProblem(cause, 'sign-in')); setPasskeyBusy(false); }
  };
  const prompt = mcpUrl ? ownerLoginPrompt(mcpUrl, requestId) : undefined;
  const command = mcpUrl ? ownerLoginCommand(mcpUrl, requestId) : undefined;
  const copy = (text: string, what: string) => {
    setCopyError('');
    void navigator.clipboard.writeText(text).then(() => setCopied(what)).catch(() => setCopyError('Clipboard unavailable. Select and copy the text above.'));
  };
  useEffect(() => {
    let active = true; const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    setMcpUrl(undefined); setDiscoveryError(''); setCopied('');
    void fetch('/.well-known/gbrain', { credentials: 'omit', redirect: 'error', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Server discovery is unavailable.');
        const info = await response.json();
        if (typeof info?.endpoint !== 'string') throw new Error('Server discovery has no MCP endpoint.');
        const endpoint = new URL(info.endpoint);
        if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/mcp'
          || !/^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])$/i.test(endpoint.hostname)) {
          throw new Error('Server discovery returned an invalid MCP endpoint.');
        }
        if (active) setMcpUrl(endpoint.toString());
      }).catch(() => {
        if (active) setDiscoveryError('The address of this server is not available. Ask the person who runs the brain host to check its public URL. You can still sign in with the owner credential below.');
      }).finally(() => clearTimeout(timeout));
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [discoveryAttempt]);
  const submit = async (event: FormEvent) => {
    event.preventDefault(); setError(''); setLoading(true);
    try { await api.login(token); setToken(''); onLogin(); }
    catch (cause) {
      setError(cause instanceof ApiError && cause.status === 401
        ? 'The owner bootstrap credential was not accepted. An OAuth access token or client secret cannot sign in to this dashboard. Ask the brain host administrator for a fresh sign-in link.'
        : cause instanceof Error ? cause.message : 'Could not reach the owner sign-in service. Check the server and try again.');
    } finally { setLoading(false); }
  };
  return <div className="login-page"><section className="login-box" aria-labelledby="owner-login-title">
    <div className="login-brand"><BrandMark /><span>ActVox team brain</span></div>
    <h1 id="owner-login-title" className="login-logo">Owner sign-in</h1>
    {requestId && <p role="status">A client waits for your approval. After you sign in, the approval page opens.</p>}
    {passkey && <div className="login-passkey">
      <button type="button" className="btn btn-primary btn-wide" disabled={passkeyBusy} onClick={() => void usePasskey()}>{passkeyBusy ? 'Waiting for your device…' : 'Sign in with passkey'}</button>
      {passkeyError && <p role="alert" className="login-error">{passkeyError}</p>}
      <button type="button" className="btn btn-quiet btn-wide" aria-expanded={others} onClick={() => setOthers(value => !value)}>Other ways to sign in</button>
    </div>}
    {(passkey === false || others) && <div className="login-others">
      <h2>Sign-in link</h2>
      <p>On the computer that runs the brain, run this command in your own terminal. Then open the link here. It works once, for five minutes. It signs you in as the owner, so never paste it into a chat with an assistant.</p>
      {passkey === false && <p className="muted">After you sign in, you can add a passkey. Then you do not need this command again.</p>}
      {command && <><h3 id="owner-login-command">Owner sign-in command</h3>
      <Command text={command} titleId="owner-login-command" />
      <button type="button" className="btn btn-secondary btn-wide" onClick={() => copy(command, 'command')}>{copied === 'command' ? 'Command copied' : 'Copy owner sign-in command'}</button>
      <p className="grant-help">~/.gbrain/serve/admin-token is where gbrain mcp expose keeps the owner credential. If your server keeps it in another file, use that path.</p></>}
      {!prompt && !discoveryError && <p role="status">Finding the address of this server…</p>}
      {discoveryError && <p role="alert">{discoveryError} <button type="button" className="btn btn-secondary" onClick={() => setDiscoveryAttempt(attempt => attempt + 1)}>Try again</button></p>}
      {copyError && <p role="alert">{copyError}</p>}
      {prompt && <details className="fold">
        <summary>Someone else runs the brain host</summary>
        <h3 id="owner-login-prompt">Prompt for the host administrator</h3>
        <Command text={prompt} titleId="owner-login-prompt" />
        <button type="button" className="btn btn-secondary btn-wide" onClick={() => copy(prompt, 'prompt')}>{copied === 'prompt' ? 'Prompt copied' : 'Copy owner sign-in prompt'}</button>
      </details>}
      <details className="fold">
        <summary>Owner credential</summary>
        <form noValidate onSubmit={submit}>
          <label htmlFor="owner-bootstrap-token">Owner bootstrap credential</label>
          <input id="owner-bootstrap-token" type="password" autoComplete="off" value={token} disabled={loading} onChange={event => setToken(event.target.value)} />
          <button type="submit" className="btn btn-secondary btn-wide" disabled={loading || !token.trim()}>{loading ? 'Signing in…' : 'Sign in as owner'}</button>
          {error && <p role="alert" className="login-error">{error}</p>}
        </form>
      </details>
    </div>}
  </section></div>;
}
