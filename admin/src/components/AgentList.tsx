// ActVox fork: the list of clients and the plain words for the state of a client.
import { useState } from 'react';
import { formatDate, timeAgo } from '../lib/format';
import { useRows } from '../lib/use-phone';
import { Breakable } from './Copy';
import { Select } from './Select';

export type Connection = 'connected' | 'never' | 'signed_out' | 'idle' | 'revoked';
type State = Connection | 'active'; // 'active' only from a server that does not send `connection` yet.
export interface ClientRow {
  id: string; name: string; auth_type: 'oauth' | 'api_key'; client_name?: string; grant_types: string[]; scope: string;
  source_id: string | null; federated_read: string[]; last_used_at: string | null; total_requests: number; requests_today: number;
  status: 'active' | 'revoked'; created_at: string; connection?: Connection; sign_in_ends_at?: string | null;
}

const words: Record<State, string> = { connected: 'Connected', never: 'Never connected', signed_out: 'Signed out', idle: 'Idle', revoked: 'Revoked', active: 'Active' };
const order: State[] = ['connected', 'active', 'signed_out', 'never', 'idle', 'revoked'];
const stateOf = (client: ClientRow): State => client.status === 'revoked' ? 'revoked' : client.connection ?? 'active';
const usesBrowser = (client: ClientRow) => String(client.grant_types).includes('authorization_code');
const WEEK = 7 * 86_400_000;
const endsSoon = (client: ClientRow) => stateOf(client) === 'connected' && !!client.sign_in_ends_at && new Date(client.sign_in_ends_at).getTime() - Date.now() < WEEK;

export function StateWord({ client }: { client: ClientRow }) {
  const state = stateOf(client);
  return <span className={`state state-${state}`}>{words[state]}</span>;
}

/** What the state means and, if a person must act, what to do. */
export function StateNote({ client }: { client: ClientRow }) {
  const browser = usesBrowser(client); const state = stateOf(client);
  const text: Record<State, string> = {
    connected: client.sign_in_ends_at ? `The sign-in is valid until ${formatDate(client.sign_in_ends_at)}.` : browser ? 'The sign-in is valid.' : 'This client sent a request in the last 30 days.',
    never: `This client sent no request yet. ${browser ? 'Open the app, add this server and sign in there.' : 'Check that the app has its credentials.'} If nobody needs it, revoke it.`,
    signed_out: 'The sign-in ended. Open the app and connect it to this server again. The registration and its permissions stay the same.',
    idle: 'This client sent no request in the last 30 days. Its credentials still work. If nobody needs it, revoke it.',
    revoked: 'This client has no access any more.',
    active: 'This client is not revoked. The server does not say if it is connected.',
  };
  return <div className="state-note"><StateWord client={client} /><p>{text[state]}</p></div>;
}

export function AgentList({ clients, onOpen }: { clients: ClientRow[]; onOpen: (client: ClientRow) => void }) {
  const rowsOnly = useRows();
  const [filter, setFilter] = useState('all'); const [showRevoked, setShowRevoked] = useState(false);
  const count = (state: State) => clients.filter(client => stateOf(client) === state).length;
  const revoked = count('revoked');
  const visible = clients.filter(client => filter === 'all' ? showRevoked || stateOf(client) !== 'revoked' : stateOf(client) === filter)
    // The last used client first, so a client that nobody uses goes to the end by itself.
    .sort((a, b) => Number(stateOf(a) === 'revoked') - Number(stateOf(b) === 'revoked') || (Date.parse(b.last_used_at ?? '') || 0) - (Date.parse(a.last_used_at ?? '') || 0));
  const needsPerson = [[count('never'), 'never connected'], [count('signed_out'), 'signed out'], [clients.filter(endsSoon).length, 'ends soon']].filter(([n]) => n);
  // Several registrations of one app have the same name. The date tells which one is old.
  const registered = (client: ClientRow) => `Registered ${formatDate(client.created_at)}`;
  const lastUsed = (client: ClientRow) => client.last_used_at ? timeAgo(client.last_used_at) : `Never · ${registered(client)}`;
  const ends = (client: ClientRow) => endsSoon(client) && <span className="needs-person">Sign-in ends {formatDate(client.sign_in_ends_at!, false)}</span>;
  const name = (client: ClientRow) => <Breakable text={client.name || client.client_name || client.id} />;
  return <>
    <div className="list-tools">
      <Select className="gb-select-inline" ariaLabel="Filter by state" value={filter} onChange={setFilter}
        options={[{ value: 'all', label: 'All states' }, ...order.filter(count).map(state => ({ value: state, label: `${words[state]} (${count(state)})` }))]} />
      <p className="summary">{needsPerson.length ? needsPerson.map(([n, label]) => `${n} ${label}`).join(' · ') : `${clients.length - revoked} clients`}</p>
    </div>
    {!visible.length && <p className="empty">{filter === 'all' ? 'All clients are revoked.' : 'No client has this state.'}</p>}
    {visible.length > 0 && (rowsOnly ? <ul className="rows" aria-label="Clients">{visible.map(client => <li key={client.auth_type + client.id}>
      <button type="button" className="row" onClick={() => onOpen(client)}><span className="row-name">{name(client)}</span>
        <span className="row-meta"><StateWord client={client} />{` · ${client.last_used_at ? lastUsed(client) : registered(client)}`}{client.requests_today > 0 && ` · ${client.requests_today} today`}</span>
        {ends(client)}</button>
    </li>)}</ul> : <table className="data-table">
      <thead><tr><th>Name</th><th>State</th><th className="wide-only">Permissions</th><th className="wide-only">Sources</th><th className="number">Requests, 24 h</th><th className="number">All requests</th><th>Last used</th></tr></thead>
      <tbody>{visible.map(client => <tr key={client.auth_type + client.id} onClick={() => onOpen(client)}>
        <td className="name-cell"><button type="button" className="client-name-button" onClick={event => { event.stopPropagation(); onOpen(client); }}>{name(client)}</button></td>
        <td><StateWord client={client} />{ends(client)}</td>
        <td className="wide-only">{(client.scope || '').split(' ').filter(Boolean).join(', ') || 'None'}</td>
        <td className="wide-only nowrap">{client.auth_type === 'api_key' ? 'API key: all sources' : `Writes ${client.source_id || 'none'}, reads ${(client.federated_read || []).length}`}</td>
        <td className="number">{client.requests_today || 0}</td><td className="number">{client.total_requests || 0}</td>
        <td>{lastUsed(client)}</td>
      </tr>)}</tbody>
    </table>)}
    {filter === 'all' && revoked > 0 && <button type="button" className="btn btn-quiet" aria-expanded={showRevoked} onClick={() => setShowRevoked(value => !value)}>{showRevoked ? 'Hide' : 'Show'} {revoked} revoked</button>}
  </>;
}
