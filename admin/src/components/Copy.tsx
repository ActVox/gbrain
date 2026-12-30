// ActVox fork: one Copy control, for an ID in a line and for a block of code.
import { Fragment, useEffect, useState } from 'react';
import { Icon } from './icons';

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'ready' | 'copied' | 'failed'>('ready');
  useEffect(() => {
    if (state === 'ready') return;
    const timer = setTimeout(() => setState('ready'), 2500);
    return () => clearTimeout(timer);
  }, [state]);
  return <span className="copy">
    <button type="button" className="icon-btn" aria-label={label} title={label}
      onClick={() => { try { void navigator.clipboard.writeText(text).then(() => setState('copied')).catch(() => setState('failed')); } catch { setState('failed'); } }}>
      <Icon name={state === 'copied' ? 'check' : 'copy'} size={18} />
    </button>
    <span role="status" className={state === 'failed' ? 'copy-failed' : 'sr-only'}>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select the text and copy it.' : ''}</span>
  </span>;
}
/** An ID or an address: wraps at any place, because a person copies it and does not read it. */
export function CopyValue({ text, label }: { text: string; label: string }) {
  return <span className="copy-value"><code>{text}</code><CopyButton text={text} label={label} /></span>;
}
export function CodeBlock({ text, label }: { text: string; label: string }) {
  return <div className="command"><pre>{text}</pre><CopyButton text={text} label={label} /></div>;
}
/** A command for a person to read: a line never breaks inside an option such as --url. */
export function Command({ text, titleId }: { text: string; titleId: string }) {
  return <div className="command" role="group" aria-labelledby={titleId}><pre>{text.split(/(--[\w-]+)/).map((part, index) => index % 2 ? <span key={index} className="nowrap">{part}</span> : part)}</pre></div>;
}
/** Long names wrap at a hyphen, an underscore, a dot or a slash, not in the middle of a word. */
export function Breakable({ text }: { text: string }) {
  return <>{text.split(/(?<=[_./:@-])/).map((part, index) => <Fragment key={index}>{index > 0 && <wbr />}{part}</Fragment>)}</>;
}
