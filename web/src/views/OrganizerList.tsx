import { useState } from 'react';
import { projectCode } from '../../../shared/constants';

export interface Overview {
  people: { id: number; name: string; email: string; college: string; teamId: number | null; verified: boolean; createdAt: string }[];
  teams: { id: number; title: string; cap: number }[];
  mail: { id: number; recipient: string; kind: 'confirm' | 'signin' | 'reminder'; status: string; transport: string; createdAt: string }[];
}

const kinds = { test: 'Delivery test', confirm: 'Confirmation', signin: 'Sign-in link', reminder: 'Event reminder' };
const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function OrganizerList({ data, tab }: { data: Overview; tab: 'Registrations' | 'Teams' | 'Email' }) {
  const [search, setSearch] = useState('');
  const teams = new Map(data.teams.map((team) => [team.id, team.title]));
  const rows = tab === 'Registrations' ? data.people.map((p) => ({
    id: p.id, title: p.name, detail: [p.email, p.college, p.teamId ? teams.get(p.teamId) : 'No team', date(p.createdAt)].join(' · '),
    badge: p.verified ? 'Verified' : 'Pending',
  })) : tab === 'Teams' ? data.teams.map((team) => {
    const members = data.people.filter((p) => p.teamId === team.id);
    return { id: team.id, title: projectCode(team.id) + ' · ' + team.title,
      detail: members.map((p) => p.name).join(', ') || 'No members', badge: members.length + ' / ' + team.cap };
  }) : data.mail.map((m) => ({
    id: m.id, title: m.recipient, detail: [kinds[m.kind], m.transport, date(m.createdAt)].join(' · '), badge: m.status,
  }));
  const visible = rows.filter((r) => [r.title, r.detail, r.badge].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="no-print">
    <div className="field">
      <label className="lb" htmlFor="admin-search">Search {tab.toLowerCase()}</label>
      <input id="admin-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
    </div>
    {tab === 'Email' && <p className="resend-help">Latest 200 attempts. Accepted means the mail service took the message. Inbox delivery is unconfirmed.</p>}
    {!visible.length && <div className="card">{search ? 'No matches.' : 'No entries yet.'}</div>}
    {visible.map((row) => <div className="rrow organizer-row" key={row.id}>
      <div className="rt"><b>{row.title}</b><small>{row.detail}</small></div>
      <span className="tag" data-status={row.badge}>{row.badge}</span>
    </div>)}
  </div>;
}
