// ActVox fork: how the owner signs in. The list of passkeys, and the way to end every session.
import { useEffect, useState, type FormEvent } from 'react';
import { ConfirmSheet, SignOutConfirm } from '../components/ConfirmSheet';
import { Dialog } from '../components/Dialog';
import { Icon } from '../components/icons';
import { keepFocusOnPage } from '../lib/dialog-focus';
import { formatDate, timeAgo } from '../lib/format';
import { addPasskey, browserHasPasskeys, deviceName, passkeyApi, passkeyProblem, returnToSignInPage, type Passkey, type PasskeyList } from '../lib/passkeys';

export function SignInPage() {
  const [list, setList] = useState<PasskeyList>(); const [error, setError] = useState('');
  const [adding, setAdding] = useState(false); const [renaming, setRenaming] = useState<Passkey>();
  const [removing, setRemoving] = useState<Passkey>(); const [signOut, setSignOut] = useState(false);
  const load = () => passkeyApi.list().then(value => { setList(value); setError(''); keepFocusOnPage(); })
    .catch(cause => setError(cause instanceof Error ? cause.message : 'Passkeys are unavailable.'));
  useEffect(() => { void load(); }, []);
  const usable = browserHasPasskeys();
  return <div className="narrow">
    <header className="page-head"><h1 className="page-title">Sign-in</h1></header>
    <section className="block" aria-labelledby="passkeys-title">
      <h2 id="passkeys-title">Passkeys</h2>
      <p className="muted">A passkey signs you in with Face ID, Touch ID or the lock of your device. There is no code to copy.</p>
      {error && <p role="alert" className="error-text">Could not load the passkeys. {error} <button type="button" className="btn btn-secondary" onClick={() => void load()}>Try again</button></p>}
      {!list && !error && <p role="status" className="muted">Loading passkeys…</p>}
      {list && list.passkeys.length > 0 && <ul className="rows" aria-label="Passkeys">
        {list.passkeys.map(passkey => <li key={passkey.id} className="row row-with-actions">
          <div className="row-text"><span className="row-name">{passkey.name}</span>
            <span className="row-meta">{passkey.last_used_at ? `Used ${timeAgo(passkey.last_used_at)}` : 'Not used yet'} · Added {formatDate(passkey.created_at)} · {passkey.synced ? 'Synced' : 'This device only'}</span></div>
          <button type="button" className="icon-btn" aria-label={`Rename ${passkey.name}`} title="Rename" onClick={() => setRenaming(passkey)}><Icon name="rename" size={18} /></button>
          <button type="button" className="icon-btn" aria-label={`Remove ${passkey.name}`} title="Remove" onClick={() => setRemoving(passkey)}><Icon name="remove" size={18} /></button>
        </li>)}
      </ul>}
      {list && !list.passkeys.length && <p className="empty">No passkey yet.</p>}
      {list && (!list.supported ? <p className="muted">This server has no public address that can hold a passkey. Set its public URL, then come back.</p>
        : !usable ? <p className="muted">This browser cannot make a passkey. Open this page in Safari or Chrome on your own device.</p>
        : list.can_add ? <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>Add passkey</button>
        : <div className="notice"><p>A new passkey needs a sign-in from the last 15 minutes.</p>
            <button type="button" className="btn btn-secondary" onClick={() => { returnToSignInPage(); window.location.hash = 'login'; }}>Sign in again</button></div>)}
    </section>
    <section className="block" aria-labelledby="sessions-title">
      <h2 id="sessions-title">Sessions</h2>
      <p className="muted">A session lasts 24 hours, or 7 days after a sign-in link. If you lost a device, end every session.</p>
      <button type="button" className="btn btn-secondary" onClick={() => setSignOut(true)}>Sign out everywhere</button>
    </section>
    {adding && <NameDialog title="Add passkey" action="Continue" busyText="Waiting for your device…" initial={deviceName()} help="Next, your device asks for Face ID, Touch ID or its lock code."
      onClose={() => setAdding(false)} onSave={async name => {
        try { await addPasskey(name); } catch (cause) { throw new Error(passkeyProblem(cause, 'add')); }
        setAdding(false); await load();
      }} />}
    {renaming && <NameDialog title="Rename passkey" action="Save" busyText="Saving…" initial={renaming.name} onClose={() => setRenaming(undefined)}
      onSave={async name => { await passkeyApi.rename(renaming.id, name); setRenaming(undefined); await load(); }} />}
    {removing && <ConfirmSheet title={`Remove ${removing.name}?`} action="Remove passkey" danger onClose={() => setRemoving(undefined)}
      text={`You cannot sign in with it any more. Delete it in the password settings of the device too.${list?.passkeys.length === 1 ? ' It is your last passkey: after this you need a sign-in link.' : ''}`}
      onConfirm={async () => { await passkeyApi.remove(removing.id); setRemoving(undefined); await load(); }} />}
    {signOut && <SignOutConfirm onClose={() => setSignOut(false)} onDone={() => { window.location.hash = 'login'; }} />}
  </div>;
}

function NameDialog({ title, action, busyText, initial, help, onSave, onClose }: { title: string; action: string; busyText: string; initial: string; help?: string; onSave: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(initial); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [noName, setNoName] = useState(false); // Only this mistake belongs to the field.
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) { setNoName(true); setError('Enter a name.'); document.getElementById('passkey-name')?.focus(); return; }
    setBusy(true); setError('');
    try { await onSave(name.trim()); } catch (cause) { setError(cause instanceof Error ? cause.message : 'The request failed. Try again.'); setBusy(false); }
  };
  return <Dialog title={title} titleId="passkey-name-title" onClose={onClose} busy={busy} size="small"><form noValidate onSubmit={submit}>
    <label htmlFor="passkey-name">Name</label>
    <input id="passkey-name" value={name} maxLength={60} autoComplete="off" aria-invalid={noName} aria-describedby="passkey-name-note" disabled={busy} onChange={event => { setName(event.target.value); if (noName) { setNoName(false); setError(''); } }} />
    <div id="passkey-name-note">{error ? <p role="alert" className="error-text">{error}</p> : help && <p className="grant-help">{help}</p>}</div>
    <div className="dialog-actions">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="submit" className="btn btn-primary" disabled={busy} data-autofocus>{busy ? busyText : action}</button>
    </div>
  </form></Dialog>;
}

const DISMISSED = 'gbrain-admin-passkey-hint';
/** One line on the Dashboard while there is no passkey. The owner can put it away for good. */
export function PasskeyHint() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    try { if (localStorage.getItem(DISMISSED)) return; } catch { /* Show it. */ }
    if (!browserHasPasskeys()) return;
    let active = true;
    void passkeyApi.list().then(list => { if (active) setShow(list.supported && list.passkeys.length === 0); }).catch(() => { /* No line, no harm. */ });
    return () => { active = false; };
  }, []);
  if (!show) return null;
  return <div className="hint"><p><a href="#sign-in">Add a passkey</a>: next time you sign in with Face ID or Touch ID.</p>
    <button type="button" className="icon-btn" aria-label="Hide this line" title="Hide" onClick={() => { setShow(false); try { localStorage.setItem(DISMISSED, '1'); } catch { /* It comes back next time. */ } }}><Icon name="close" size={18} /></button></div>;
}
