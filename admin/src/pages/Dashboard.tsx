import { useState, useEffect, useRef, type ReactNode } from 'react';
import { api } from '../api';
import { RequestDetails, RequestList, type RequestRow } from '../components/RequestList';
import { resultKind } from '../lib/format';
import { startVisibilityPoll } from '../lib/visibility-poll';

interface FeedEvent {
  agent: string; operation: string; scopes: string; latency_ms: number; status: string; timestamp: string;
}
interface Snapshot {
  stats: { connected_agents: number; requests_today: number; active_tokens: number };
  health: { expiring_soon: number; error_rate: string };
  at: Date;
}

export function DashboardPage({ notice }: { notice?: ReactNode } = {}) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  // #8913 state values match upstream; the labels below are the ActVox display text.
  const [sseStatus, setSseStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting');
  const everConnected = useRef(false);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [detail, setDetail] = useState<RequestRow | null>(null);

  useEffect(() => {
    let active = true;
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      try {
        const [stats, health] = await Promise.all([api.stats(), api.health()]);
        if (active) { setSnapshot({ stats, health, at: new Date() }); setFailed(false); }
      } catch { if (active) setFailed(true); }
      finally { pending = false; }
    }
    void refresh();
    // #5061: both calls are full-table aggregates on Postgres; a background tab stops polling.
    const stopPoll = startVisibilityPoll(refresh, 30000, document);
    return () => { active = false; stopPoll(); };
  }, [retry]);

  useEffect(() => {
    setSseStatus('connecting');
    const es = new EventSource('/admin/events', { withCredentials: true });
    es.onopen = () => { everConnected.current = true; setSseStatus('connected'); };
    es.onmessage = e => {
      try {
        const event = JSON.parse(e.data) as FeedEvent;
        if (['agent', 'operation', 'scopes', 'status', 'timestamp'].every(key => typeof event[key as keyof FeedEvent] === 'string') && Number.isFinite(event.latency_ms)) {
          setEvents(previous => [event, ...previous].slice(0, 50));
        }
      } catch { /* Ignore malformed frames without interrupting subsequent events. */ }
    };
    // An open EventSource owns its retry lifecycle. Closing on error disables it.
    es.onerror = () => setSseStatus(es.readyState === EventSource.CLOSED ? 'disconnected' : 'connecting');
    return () => { es.onopen = null; es.onmessage = null; es.onerror = null; es.close(); };
  }, [retry]);

  const sseLabel = sseStatus === 'connected' ? 'Connected' : sseStatus === 'disconnected' ? 'Disconnected' : everConnected.current ? 'Reconnecting' : 'Connecting';
  const visible = events.filter(event => (filter === 'all' || resultKind(event.status) === filter)
    && `${event.agent} ${event.operation}`.toLowerCase().includes(query.trim().toLowerCase()));

  return <>
    <header className="page-head"><h1 className="page-title">Dashboard</h1><div className="page-actions"><button type="button" className="icon-btn" aria-label="Refresh" title="Refresh" onClick={() => setRetry(value => value + 1)}><svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="M20 11a8.1 8.1 0 0 0 -15.5 -2m-.5 -4v4h4" /><path d="M4 13a8.1 8.1 0 0 0 15.5 2m.5 4v-4h-4" /></svg></button></div></header>
    {notice}
    <p className="data-freshness" role="status">{failed ? snapshot ? 'Updates unavailable. Showing the last successful snapshot.' : 'Dashboard data unavailable. Use Refresh to try again.' : snapshot ? `Updated ${snapshot.at.toLocaleTimeString('en-GB')} · Refreshes every 30 seconds` : 'Loading dashboard data…'}</p>
    <div className="metrics" aria-label="Brain metrics">
      {[
        ['Registered clients', snapshot?.stats.connected_agents, 'Registrations, not live connections'],
        ['Requests, 24 h', snapshot?.stats.requests_today, 'All agents together'],
        ['Valid access tokens', snapshot?.stats.active_tokens, snapshot ? `${snapshot.health.expiring_soon} end within 24 hours` : 'Not expired yet'],
        ['Errors, 24 h', snapshot?.health.error_rate, 'Share of all requests'],
      ].map(([label, value, help]) => <div className="metric" key={label}><div className="metric-label">{label}</div><div className="metric-value">{value ?? '—'}</div><p className="metric-help">{help}</p></div>)}
    </div>
    <section className="block" aria-labelledby="activity-heading">
      <div className="activity-heading"><h2 id="activity-heading">Live requests</h2><span role="status" className={`state state-${sseStatus === 'connected' ? 'ok' : 'signed_out'}`}>{sseLabel}</span></div>
      <p className="muted">Requests since you opened this page. <a href="#log">Open the request log</a> for older ones.</p>
      <div className="list-tools"><div className="segmented" role="group" aria-label="Filter by result">{[['all', 'All'], ['error', 'Errors'], ['ok', 'Success']].map(([value, label]) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}</button>)}</div>
        <input type="search" aria-label="Find a request" value={query} onChange={event => setQuery(event.target.value)} placeholder="Agent or operation" /></div>
      {visible.length === 0 ? <p className="empty">{events.length ? 'No matching requests. Clear the search or choose All.' : sseStatus === 'connected' ? 'No requests yet. New ones appear here.' : 'Live requests are unavailable until the connection is back.'}</p>
        : <RequestList label="Live requests" onOpen={setDetail} rows={visible.map((event, index) => ({ ...event, key: `${event.timestamp}-${index}`, time: event.timestamp }))} />}
    </section>
    {detail && <RequestDetails row={detail} onClose={() => setDetail(null)} />}
  </>;
}
