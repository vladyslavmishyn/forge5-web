import { TeamEditor, type AdminTeam } from './TeamEditor';
import { useState } from 'react';
import { Register, type Participant } from './Register';
import { api, errMsg } from '../api';
import { Msg } from '../components/Msg';
import { useFlash } from '../useFlash';
import { projectCode, type Phase } from '../../../shared/constants';

export interface Overview {
  people: { id: number; name: string; email: string; college: string; teamId: number | null; verified: boolean; createdAt: string }[];
  teams: AdminTeam[];
  mail: { id: number; recipient: string; kind: 'confirm' | 'signin' | 'reminder'; status: string; transport: string; createdAt: string }[];
}

const kinds = { test: 'Delivery test', confirm: 'Confirmation', signin: 'Sign-in link', reminder: 'Event reminder' };
const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function OrganizerList({ data, tab, phase, refresh }: { phase: Phase; refresh: () => Promise<void>; data: Overview; tab: 'Registrations' | 'Teams' | 'Email' }) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Participant | null>(null);
  const [project, setProject] = useState<AdminTeam | 'new' | null>(null);
  const locked = phase !== 'reg' && phase !== 'build';
  const [loading, setLoading] = useState(false);
  const [msg, flash] = useFlash();
  async function edit(id: number) {
    setLoading(true);
    try {
      setEditing(await api<Participant>(`/admin/participants/${id}`));
      window.scrollTo(0, 0);
    } catch (err) {
      flash(errMsg(err), true);
    } finally {
      setLoading(false);
    }
  }
  if (project) return <TeamEditor team={project === 'new' ? null : project} people={data.people} locked={locked}
    cancel={() => setProject(null)} saved={async () => {
      await refresh();
      setProject(null);
      flash(project === 'new' ? 'Project created.' : 'Project and team updated.');
      window.scrollTo(0, 0);
    }} />;
  if (editing) return <Register assisted phase={phase} participant={editing}
    teams={data.teams.map(team => ({ ...team, size: data.people.filter(p => p.teamId === team.id).length }))}
    onCancel={() => setEditing(null)}
    onCreated={async () => {
      await refresh();
      setEditing(null);
      flash('Participant updated.');
      window.scrollTo(0, 0);
    }} />;
  const teams = new Map(data.teams.map((team) => [team.id, team.title]));
  const rows = tab === 'Registrations' ? data.people.map((p) => ({
    id: p.id, title: p.name, detail: [p.email, p.college, p.teamId ? teams.get(p.teamId) : 'No team', date(p.createdAt)].join(' · '),
    badge: p.verified ? 'Verified' : 'Pending',
  })) : tab === 'Teams' ? data.teams.map((team) => {
    const members = data.people.filter((p) => p.teamId === team.id);
    return { id: team.id, title: projectCode(team.id) + ' · ' + team.title,
      detail: (team.requestsOpen ? '' : 'Requests closed · ') + (members.map((p) => p.name).join(', ') || 'No members'),
      badge: members.length + ' / ' + team.cap };
  }) : data.mail.map((m) => ({
    id: m.id, title: m.recipient, detail: [kinds[m.kind], m.transport, date(m.createdAt)].join(' · '), badge: m.status,
  }));
  const visible = rows.filter((r) => [r.title, r.detail, r.badge].join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="no-print">
    <Msg state={msg} />
    <div className="field">
      <label className="lb" htmlFor="admin-search">Search {tab.toLowerCase()}</label>
      <input id="admin-search" type="search" value={search} onChange={(e) => setSearch(e.target.value)} />
    </div>
    {tab === 'Teams' && <div className="filters">
      <button className="btn p sm" disabled={locked} onClick={() => setProject('new')}>+ New project</button>
      {locked && <span>Teams are locked during voting and results.</span>}
    </div>}
    {tab === 'Email' && <p className="resend-help">Latest 200 attempts. Accepted means the mail service took the message. Inbox delivery is unconfirmed.</p>}
    {!visible.length && <div className="card">{search ? 'No matches.' : 'No entries yet.'}</div>}
    {visible.map((row) => <div className="rrow organizer-row" key={row.id}>
      <div className="rt"><b>{row.title}</b><small>{row.detail}</small></div>
      <span className="tag" data-status={row.badge}>{row.badge}</span>
      {tab === 'Teams' && <button type="button" className="btn w sm" aria-label={`Edit ${row.title}`}
        disabled={locked} onClick={() => {
          setProject(data.teams.find(t => t.id === row.id) ?? null);
          window.scrollTo(0, 0);
        }}>Edit</button>}
      {tab === 'Registrations' && <button type="button" className="btn w sm" aria-label={`Edit ${row.title}`}
        disabled={loading || (phase !== 'reg' && phase !== 'build')} onClick={() => edit(row.id)}>Edit</button>}
    </div>)}
  </div>;
}
