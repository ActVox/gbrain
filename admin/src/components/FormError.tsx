// ActVox fork: the action row of a dialog is always in view, so the answer to an
// action can be far up or down in the form. These bring the answer into view.
import { useEffect, useRef, type ReactNode } from 'react';

export function FormError({ children }: { children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => { line.current?.scrollIntoView({ block: 'nearest' }); }, [children]);
  return <p ref={line} role="alert" className="error-text form-answer">{children}</p>;
}
/** A question that opens inside a form: it comes into view and takes the focus, because its button is gone. */
export function Question({ label, children }: { label: string; children: ReactNode }) {
  const block = useRef<HTMLDivElement>(null);
  useEffect(() => { block.current?.focus({ preventScroll: true }); block.current?.scrollIntoView({ block: 'nearest' }); }, []);
  return <div ref={block} role="group" aria-label={label} tabIndex={-1} className="ruled question">{children}</div>;
}
export function ScrollHere() {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: 'start' }); }, []);
  return <span ref={mark} className="form-answer" aria-hidden="true" />;
}
