import { useState, useEffect, useRef } from 'react';
import { api } from '../api';
import { Select } from '../components/Select';
import { RequestDetails, RequestList, type RequestRow } from '../components/RequestList';
import { formatDate } from '../lib/format';

interface LogEntry {
  id: number;
  token_name: string;
  agent_name: string;
  operation: string;
  latency_ms: number;
  status: string;
  params: Record<string, unknown> | null;
  error_message: string | null;
  created_at: string;
}

export function RequestLogPage() {
  const [data, setData] = useState<{ rows: LogEntry[]; total: number; page: number; pages: number; retention_days?: number | null; pruned_before?: string | null }>({
    rows: [], total: 0, page: 1, pages: 1,
  });
  const [page, setPage] = useState(1);
  const [agentFilter, setAgentFilter] = useState('all');
  const [resultFilter, setResultFilter] = useState('all');
  const list = useRef<HTMLDivElement>(null); const turned = useRef(false);
  const [detail, setDetail] = useState<RequestRow | null>(null);
  const [loaded, setLoaded] = useState(false); const [error, setError] = useState('');
  // Every agent seen so far: a filtered page has only one, and the list must still offer the others.
  const [agentNames, setAgentNames] = useState<Record<string, string>>({});

  useEffect(() => { loadPage(page); }, [page, agentFilter, resultFilter]);

  // Next and Previous stand at the end of the list, and the new page starts at its top.
  useEffect(() => {
    if (!turned.current) return;
    turned.current = false;
    window.scrollTo(0, 0); list.current?.focus({ preventScroll: true });
  }, [data]);
  const turn = (by: number) => { turned.current = true; setPage(p => p + by); };

  const loadPage = (p: number) => {
    const qs = (agentFilter !== 'all' ? `&agent=${encodeURIComponent(agentFilter)}` : '') + (resultFilter !== 'all' ? `&status=${resultFilter}` : '');
    api.requests(p, qs).then((next: typeof data) => {
      setData(next); setLoaded(true); setError('');
      setAgentNames(known => ({ ...known, ...Object.fromEntries(next.rows.filter(r => r.token_name).map(r => [r.token_name, r.agent_name || r.token_name])) }));
    }).catch(cause => setError(cause instanceof Error ? cause.message : 'The request log is unavailable.'));
  };

  const formatParams = (params: Record<string, unknown> | null) => {
    if (!params) return null;
    const { query, slug, partial, limit, ...rest } = params as any;
    const parts: string[] = [];
    if (query) parts.push(`"${query}"`);
    if (slug) parts.push(slug);
    if (partial) parts.push(`~${partial}`);
    if (limit) parts.push(`limit=${limit}`);
    if (Object.keys(rest).length > 0) parts.push(`+${Object.keys(rest).length} params`);
    return parts.join(' ');
  };

  const filtered = agentFilter !== 'all' || resultFilter !== 'all';
  return (
    <>
      <header className="page-head"><h1 className="page-title">Request log</h1></header>
      <div className="list-tools list-tools-pair">
        <Select className="gb-select-inline" ariaLabel="Filter by agent" value={agentFilter} onChange={value => { setAgentFilter(value); setPage(1); }}
          options={[{ value: 'all', label: 'All agents' }, ...Object.entries(agentNames).map(([id, name]) => ({ value: id, label: name }))]} />
        <Select className="gb-select-inline" ariaLabel="Filter by result" value={resultFilter} onChange={value => { setResultFilter(value); setPage(1); }}
          options={[{ value: 'all', label: 'All results' }, { value: 'success', label: 'Success' }, { value: 'success_with_warnings', label: 'Success with warnings' }, { value: 'accepted_pending', label: 'Waiting' }, { value: 'denied_after_list', label: 'Denied' }, { value: 'error', label: 'Error' }]} />
      </div>
      {error && <p role="alert" className="error-text">Could not load the request log. {error} <button type="button" className="btn btn-secondary" onClick={() => loadPage(page)}>Try again</button></p>}
      {!loaded && !error && <p role="status" className="muted">Loading requests…</p>}
      {loaded && data.rows.length === 0 && <p className="empty">{filtered ? 'No request matches these filters.' : 'No requests yet.'}</p>}
      {data.rows.length > 0 && <>
        <div ref={list} tabIndex={-1} role="group" aria-label={`Requests, page ${data.page}`}><RequestList label="Requests" onOpen={setDetail} rows={data.rows.map(r => ({
          key: r.id, agent: r.agent_name || r.token_name, agentId: r.token_name, operation: r.operation, latency_ms: r.latency_ms,
          status: r.status, time: r.created_at, summary: formatParams(r.params), params: r.params, error: r.error_message,
        }))} /></div>
        <div className="pagination">
          <span>
            Page {data.page} of {data.pages}, {data.total} requests{data.retention_days ? `, kept for ${data.retention_days} days` : ''}
            {data.pruned_before ? `. Older requests were removed before ${formatDate(data.pruned_before)}` : ''}
          </span>
          <div className="button-row">
            <button type="button" className="btn btn-secondary" disabled={data.page <= 1} onClick={() => turn(-1)}>Previous</button>
            <button type="button" className="btn btn-secondary" disabled={data.page >= data.pages} onClick={() => turn(1)}>Next</button>
          </div>
        </div>
      </>}
      {detail && <RequestDetails row={detail} onClose={() => setDetail(null)} />}
    </>
  );
}
