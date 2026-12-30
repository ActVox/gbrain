// ActVox fork: our own question before an action that is hard to undo.
import { useState } from 'react';
import { api } from '../api';
import { Dialog } from './Dialog';

export function ConfirmSheet({ title, text, action, danger = false, onConfirm, onClose }: {
  title: string; text: string; action: string; danger?: boolean; onConfirm: () => Promise<void>; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const confirm = async () => {
    setBusy(true); setError('');
    try { await onConfirm(); } catch (cause) { setError(cause instanceof Error ? cause.message : 'The request failed. Try again.'); setBusy(false); }
  };
  return <Dialog title={title} titleId="confirm-title" onClose={onClose} busy={busy} size="small">
    <p>{text}</p>
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
      <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy} data-autofocus onClick={() => void confirm()}>{action}</button>
    </div>
  </Dialog>;
}

export function SignOutConfirm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  return <ConfirmSheet title="Sign out everywhere?" action="Sign out everywhere" danger onClose={onClose}
    text="This ends every owner session, in this browser and in all others. Agents stay connected. To come back, sign in again."
    onConfirm={async () => {
      // If the call fails, the session is most likely gone already. Go to the sign-in page in both cases.
      try { await api.signOutEverywhere(); } catch { /* see above */ }
      onDone();
    }} />;
}
