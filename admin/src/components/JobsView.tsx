// ActVox fork: the panels of the Jobs page.
import type { WatchSnapshot } from '../pages/JobsWatch';
import { formatClock } from '../lib/format';
import { usePhone } from '../lib/use-phone';
import { Breakable } from './Copy';

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function JobsView({ snap, error }: { snap: WatchSnapshot | null; error: string | null }) {
  const phone = usePhone();
  const queue = snap?.queue_health;
  return <>
    <header className="page-head"><h1 className="page-title">Jobs</h1></header>
    {error && <p role="alert" className="error-text">{snap ? 'Updates stopped. These are the last known numbers. ' : 'Jobs are unavailable. '}{error}</p>}
    {!snap && !error && <p role="status" className="muted">Loading jobs…</p>}
    {snap && queue && <>
      <p className="data-freshness">Updated {formatClock(snap.ts_ms)} · Refreshes every second</p>
      <div className="metrics" aria-label="Queue">
        {([['Waiting', queue.waiting, 'In the queue'], ['Active', queue.active, 'Running now'],
          ['Stalled', queue.stalled, queue.stalled ? 'Started, then no answer' : 'None'],
          ['Lease bounces, 1\u00a0h', snap.lease_pressure_1h, snap.lease_pressure_1h ? 'No free slot at that time' : 'Enough free slots']] as const)
          .map(([label, value, help], index) => <div className={`metric${index > 1 && value > 0 ? ' needs-look' : ''}`} key={label}><div className="metric-label">{label}</div><div className="metric-value">{value}</div><p className="metric-help">{help}</p></div>)}
      </div>
      <section className="block" aria-labelledby="types-title"><h2 id="types-title">By type, 24 h</h2>
        {!snap.by_type.length ? <p className="empty">No jobs in the last 24 hours.</p> : phone ? <ul className="rows">{snap.by_type.slice(0, 6).map(type => <li key={type.name} className="row">
          <span className="row-line"><span className="row-name mono"><Breakable text={type.name} /></span><span className="row-time">{type.total} jobs</span></span>
          <span className="row-meta">{type.completed} done · <span className={type.failed ? 'error-text' : ''}>{type.failed} failed</span> · <span className={type.dead ? 'error-text' : ''}>{type.dead} dead</span></span>
        </li>)}</ul> : <table className="data-table"><thead><tr><th>Type</th><th className="number">Total</th><th className="number">Done</th><th className="number">Failed</th><th className="number">Dead</th></tr></thead>
          <tbody>{snap.by_type.slice(0, 6).map(type => <tr key={type.name}><td className="mono"><Breakable text={type.name} /></td><td className="number">{type.total}</td><td className="number">{type.completed}</td>
            <td className={`number${type.failed ? ' error-text' : ''}`}>{type.failed}</td><td className={`number${type.dead ? ' error-text' : ''}`}>{type.dead}</td></tr>)}</tbody></table>}
      </section>
      {snap.top_errors.length > 0 && <section className="block" aria-labelledby="errors-title"><h2 id="errors-title">Top errors, 24 h</h2>
        <ul className="rows">{snap.top_errors.slice(0, 5).map(item => <li key={item.cluster} className="row"><span className="row-line"><span className="error-message">{item.cluster}</span><span className="row-time">{item.count} times</span></span></li>)}</ul>
      </section>}
      {snap.budget_owners.length > 0 && <section className="block" aria-labelledby="budget-title"><h2 id="budget-title">Budgets</h2>
        <ul className="rows">{snap.budget_owners.slice(0, 5).map(owner => <li key={owner.owner_id} className="row"><span className="row-line"><span>Owner {owner.owner_id}</span><span className="row-time">{dollars(owner.total_spent_cents)} spent · {dollars(owner.remaining_cents)} left</span></span></li>)}</ul>
      </section>}
    </>}
  </>;
}
