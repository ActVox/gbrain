// ActVox fork: one list of requests, for the Dashboard and for the request log.
import { formatDateTime, formatDuration, resultKind, resultLabel, shorten, timeAgo } from '../lib/format';
import { useRows } from '../lib/use-phone';
import { Breakable, CodeBlock, CopyValue } from './Copy';
import { Dialog } from './Dialog';

export interface RequestRow {
  key: string | number; agent: string; operation: string; latency_ms: number; status: string; time: string;
  agentId?: string; scopes?: string; summary?: string | null; params?: unknown; error?: string | null;
}
const Result = ({ status }: { status: string }) => <span className={`state state-${resultKind(status)}`}>{resultLabel(status)}</span>;

export function RequestList({ rows, label, onOpen }: { rows: RequestRow[]; label: string; onOpen: (row: RequestRow) => void }) {
  const rowsOnly = useRows();
  if (rowsOnly) return <ul className="rows" aria-label={label}>{rows.map(row => <li key={row.key}>
    <button type="button" className="row" onClick={() => onOpen(row)}>
      <span className="row-line"><span className="row-name mono"><Breakable text={row.operation} /></span><time className="row-time" dateTime={row.time}>{timeAgo(row.time)}</time></span>
      <span className="row-meta"><Breakable text={row.agent} /></span>
      <span className="row-meta"><Result status={row.status} /> · {formatDuration(row.latency_ms)}</span>
    </button>
  </li>)}</ul>;
  const withRequest = rows.some(row => row.summary);
  return <table className="data-table"><caption className="sr-only">{label}, newest first</caption>
    <thead><tr><th>Operation</th><th>Agent</th>{withRequest && <th className="wide-only">Request</th>}<th>Result</th><th className="number">Duration</th><th>Time</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.key} onClick={() => onOpen(row)}>
      <td><button type="button" className="client-name-button mono" onClick={event => { event.stopPropagation(); onOpen(row); }}>{row.operation}</button></td>
      <td className="name-cell"><Breakable text={row.agent} /></td>
      {withRequest && <td className="wide-only request-text" title={row.summary ?? undefined}>{row.summary && <Breakable text={shorten(row.summary, 64)} />}</td>}
      <td><Result status={row.status} /></td><td className="number nowrap">{formatDuration(row.latency_ms)}</td>
      <td className="nowrap"><time dateTime={row.time}>{timeAgo(row.time)}</time></td>
    </tr>)}</tbody></table>;
}

export function RequestDetails({ row, onClose }: { row: RequestRow; onClose: () => void }) {
  const kind = resultKind(row.status);
  return <Dialog title={row.operation} titleId="request-detail-title" onClose={onClose}>
    <dl className="facts">
      <dt>Result</dt><dd><Result status={row.status} /></dd>
      {row.error && <><dt>Error</dt><dd className="error-text">{row.error}</dd></>}
      <dt>Agent</dt><dd><Breakable text={row.agent} /></dd>
      {row.agentId && row.agentId !== row.agent && <><dt>Client ID</dt><dd><CopyValue text={row.agentId} label="Copy client ID" /></dd></>}
      {row.scopes && <><dt>Permissions</dt><dd>{row.scopes.split(',').join(', ')}</dd></>}
      <dt>Duration</dt><dd>{formatDuration(row.latency_ms)}</dd>
      <dt>Time</dt><dd>{formatDateTime(row.time)}</dd>
    </dl>
    {kind === 'waiting' && <p className="muted">The server accepted this write. It was not finished when this event was recorded.</p>}
    {kind === 'error' && !row.error && <p className="muted">This event has no error message. The result alone does not identify the cause.</p>}
    {!!row.params && <><h3 className="section-title">Request</h3><CodeBlock text={JSON.stringify(row.params, null, 2)} label="Copy request" /></>}
  </Dialog>;
}
