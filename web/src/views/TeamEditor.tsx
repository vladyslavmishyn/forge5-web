import { useState } from 'react';
import { FIELDS, projectCode } from '../../../shared/constants';
import { api, errMsg, type Project } from '../api';
import type { Overview } from './OrganizerList';

export type AdminTeam = Omit<Project, 'members' | 'code'> & {
  version: string;
  ownerId: number | null;
  memberIds: number[];
};

interface Props {
  team: AdminTeam | null;
  people: Overview['people'];
  locked: boolean;
  cancel: () => void;
  saved: () => Promise<void>;
}

export function TeamEditor({ team, people, locked, cancel, saved }: Props) {
  const [title, setTitle] = useState(team?.title ?? '');
  const [blurb, setBlurb] = useState(team?.blurb ?? '');
  const [need, setNeed] = useState(team?.need ?? '');
  const [fields, setFields] = useState(team?.fields ?? []);
  const [requestsOpen, setRequestsOpen] = useState(team?.requestsOpen ?? true);
  const [cap, setCap] = useState(team?.cap ?? 4);
  const [members, setMembers] = useState(team?.memberIds ?? []);
  const [owner, setOwner] = useState(team?.ownerId ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const available = people.filter(p => p.verified && !members.includes(p.id) &&
    (p.teamId === null || p.teamId === team?.id)).sort((a, b) => a.name.localeCompare(b.name));

  async function save() {
    if (locked || busy) return;
    if (fields.length < 2) return setError('Select at least two fields.');
    if (members.length && !owner) return setError('Choose a creator from the roster.');
    setBusy(true);
    setError('');
    try {
      const body = { title, blurb, need, fields, cap, requestsOpen, memberIds: members, ownerId: owner };
      if (team) await api(`/admin/projects/${team.id}`, 'PUT', { ...body, version: team.version });
      else await api('/admin/projects', 'POST', body);
      await saved();
    } catch (e) {
      setError(errMsg(e));
      setBusy(false);
    }
  }

  return <form className="card no-print team-editor" onSubmit={e => { e.preventDefault(); void save(); }}>
    <h2>{team ? `Edit project · ${projectCode(team.id)}` : 'New project'}</h2>
    <fieldset disabled={busy || locked}>
      <label className="field"><span className="lb">Project title</span>
        <input type="text" required maxLength={80} value={title} onChange={e => setTitle(e.target.value)} />
      </label>
      <label className="field"><span className="lb">One-line pitch</span>
        <textarea required maxLength={280} value={blurb} onChange={e => setBlurb(e.target.value)} />
      </label>
      <div className="field">
        <span className="lb">Fields · Pick at least two</span>
        <div className="chips" role="group" aria-label="Project fields">
          {FIELDS.map(({ k, n }) => <button type="button" key={k} aria-pressed={fields.includes(k)}
            className={'chip' + (fields.includes(k) ? ' on' : '')}
            onClick={() => setFields(fields.includes(k) ? fields.filter(f => f !== k) : [...fields, k])}>{n}</button>)}
        </div>
      </div>
      <div className="grid2">
        <label className="field"><span className="lb">Looking for</span>
          <input type="text" maxLength={120} value={need} onChange={e => setNeed(e.target.value)} />
        </label>
        <label className="field"><span className="lb">Team size cap</span>
          <select value={cap} onChange={e => setCap(Number(e.target.value))}>
            {[2, 3, 4, 5].map(n => <option key={n} disabled={n < members.length}>{n}</option>)}
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={requestsOpen} onChange={e => setRequestsOpen(e.target.checked)} />
        <span><b>Accept new join requests</b>Closing requests keeps pending applications and allows direct admin assignments.</span>
      </label>
      <h3>Team · {members.length} / {cap}</h3>
      <p className="resend-help">The creator reviews join requests. Adding a member clears their pending requests when you save.</p>
      {members.map(id => {
        const person = people.find(p => p.id === id);
        return <div className="rrow" key={id}>
          <div className="rt"><b>{person?.name ?? 'Unknown participant'}</b><small>{person?.email}</small></div>
          <label><input type="radio" name="creator" checked={owner === id} onChange={() => setOwner(id)}
            aria-label={`Make ${person?.name} creator`} /> Creator</label>
          <button type="button" className="btn w sm" aria-label={`Remove ${person?.name}`}
            onClick={() => {
              setMembers(members.filter(m => m !== id));
              if (owner === id) setOwner(null);
            }}>Remove</button>
        </div>;
      })}
      <label className="field"><span className="lb">Add verified participant</span>
        <select value="" disabled={members.length >= cap || !available.length} onChange={e => {
          const id = Number(e.target.value);
          if (!members.length) setOwner(id);
          setMembers([...members, id]);
        }}>
          <option value="" disabled>{members.length >= cap ? 'Team full' : available.length ? 'Select a participant…' : 'No available participants'}</option>
          {available.map(p => <option key={p.id} value={p.id}>{p.name} · {p.email}</option>)}
        </select>
      </label>
      <p className="resend-help">To transfer someone from another team, use Registrations → Edit.</p>
    </fieldset>
    {(locked || error) && <div className="msg on bad" role="alert">{locked ? 'Teams are locked.' : error}</div>}
    <div className="chips">
      <button className="btn p" type="submit" disabled={busy || locked}>{busy ? 'Saving…' : team ? 'Save changes' : 'Create project'}</button>
      <button className="btn w" type="button" disabled={busy} onClick={cancel}>Cancel</button>
    </div>
  </form>;
}
