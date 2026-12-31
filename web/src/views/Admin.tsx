import { Register } from './Register';
import type { Phase } from '../../../shared/constants';
import { OrganizerList, type Overview } from './OrganizerList';
import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, errMsg, type AdminRequest } from '../api';
import { Msg } from '../components/Msg';
import { useFlash } from '../useFlash';

interface Props {
  phase: Phase;
  isAdmin: boolean;
  onAuthChange: () => Promise<void>;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

export function Admin({ phase, isAdmin, onAuthChange }: Props) {
  const [msg, flash] = useFlash();
  const [password, setPassword] = useState('');
  const [pwErr, setPwErr] = useState(false);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [tab, setTab] = useState<'Add participant' | 'Registrations' | 'Teams' | 'Email' | 'Equipment'>('Registrations');
  const [requests, setRequests] = useState<AdminRequest[] | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [data, equipment] = await Promise.all([api<Overview>('/admin/overview'), api<AdminRequest[]>('/admin/requests')]);
      setOverview(data);
      setRequests(equipment);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) await onAuthChange();
      else flash(errMsg(e), true);
    }
  }, [flash, onAuthChange]);

  useEffect(() => {
    if (!isAdmin) return;
    void load();
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 15000);
    return () => window.clearInterval(t);
  }, [isAdmin, load]);

  async function login() {
    if (busy) return;
    if (!password) {
      setPwErr(true);
      flash('Enter the admin password.', true);
      return;
    }
    setBusy(true);
    try {
      await api('/admin/login', 'POST', { password });
      setPassword('');
      setPwErr(false);
      await onAuthChange();
    } catch (e) {
      setPwErr(true);
      flash(errMsg(e), true);
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    try {
      await api('/admin/logout', 'POST', {});
    } catch (e) {
      flash(errMsg(e), true);
    }
    setOverview(null);
    setRequests(null);
    await onAuthChange();
  }

  async function markReturned(id: number) {
    try {
      await api(`/admin/requests/${id}/return`, 'POST', {});
      flash(`Request #${id} marked returned.`);
    } catch (e) {
      flash(errMsg(e), true);
    }
    await load();
  }

  if (!isAdmin) {
    return (
      <section className="view on" id="v-admin">
        <div className="sec-h">
          <h2>Admin</h2>
          <p>Organizers only. Sign in to manage registrations, teams, email and equipment.</p>
        </div>
        <Msg state={msg} />
        <div className="card" style={{ maxWidth: '460px' }}>
          <div className="field">
            <label className="lb" htmlFor="a-pw">Admin password</label>
            <input type="password" id="a-pw" autoComplete="current-password" maxLength={200}
              className={pwErr ? 'err' : undefined} value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void login(); }} />
          </div>
          <button type="button" className="btn p" onClick={login}>Sign in</button>
        </div>
      </section>
    );
  }

  const active = (requests ?? []).filter((r) => !r.returnedAt);
  const returned = (requests ?? []).filter((r) => r.returnedAt);
  const byTeam = new Map<number, AdminRequest[]>();
  for (const r of active) byTeam.set(r.projectId, [...(byTeam.get(r.projectId) ?? []), r]);

  return (
    <section className="view on" id="v-admin">
      <div className="sec-h">
        <h2>Organizer desk</h2>
        <p>{overview ? `${overview.people.filter(p => p.verified).length} verified · ${overview.people.filter(p => !p.teamId).length} without a team` : 'Loading…'}</p>
      </div>
      <Msg state={msg} />
      <div className="filters no-print">
        {(['Registrations', 'Add participant', 'Teams', 'Email', 'Equipment'] as const).map((name) =>
          <button className={'chip' + (tab === name ? ' on' : '')} key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
            {name} {name === 'Registrations' ? overview?.people.length : name === 'Teams' ? overview?.teams.length : name === 'Equipment' ? active.length : ''}
          </button>)}
      </div>
      <div className="filters no-print">
        {tab === 'Equipment' &&
        <button type="button" className="btn sm" onClick={() => window.print()}>Print pick lists</button>}
        <button type="button" className="btn w sm" onClick={() => { window.location.href = '/api/admin/registrations.csv'; }}>
          Download registrations CSV
        </button>
        <div style={{ flex: 1 }}></div>
        <button type="button" className="btn r sm" onClick={logout}>Admin sign-out</button>
      </div>

      {tab === 'Add participant' ? (
        <Register assisted phase={phase} onCreated={async () => { await Promise.all([load(), onAuthChange()]); }} />
      ) : tab !== 'Equipment' ? overview && <OrganizerList phase={phase} refresh={async () => { await Promise.all([load(), onAuthChange()]); }} key={tab} data={overview} tab={tab} /> : requests === null ? (
        <div className="card"><b>Loading…</b></div>
      ) : byTeam.size === 0 ? (
        <div className="card"><b>No open equipment requests.</b></div>
      ) : (
        [...byTeam.values()].map((reqs) => {
          const first = reqs[0]!;
          const totals = new Map<string, { name: string; qty: number }>();
          for (const r of reqs)
            for (const it of r.items) {
              const t = totals.get(it.key);
              totals.set(it.key, { name: it.name, qty: (t?.qty ?? 0) + it.qty });
            }
          return (
            <div className="card pick" key={first.projectId} style={{ marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap', marginBottom: '12px' }}>
                <div>
                  <span className="id mono" style={{ fontSize: '11.5px', fontWeight: 700 }}>{first.projectCode}</span>
                  <h3 style={{ fontSize: '19px', lineHeight: 1.12, marginTop: '4px' }}>{first.projectTitle}</h3>
                </div>
                <span className="tag" style={{ background: 'var(--lime)' }}>
                  {[...totals.values()].reduce((s, t) => s + t.qty, 0)} items out
                </span>
              </div>
              {reqs.map((r) => (
                <div key={r.id} style={{ borderTop: '3px dashed var(--ink)', paddingTop: '10px', marginTop: '10px' }}>
                  <div className="rh" style={{ fontSize: '10.5px', fontWeight: 800, letterSpacing: '.12em', textTransform: 'uppercase', color: '#5C5470', marginBottom: '7px', display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap' }}>
                    <span>Request #{r.id} · {r.requestedBy ?? 'former member'}</span>
                    <span>{fmtTime(r.createdAt)}</span>
                  </div>
                  {r.items.map((it) => (
                    <div className="mem" key={it.key}>
                      <span className="mono" style={{ minWidth: '38px', fontWeight: 700 }}>{it.qty} ×</span>
                      <span>{it.name}</span>
                    </div>
                  ))}
                  <div className="no-print" style={{ marginTop: '9px' }}>
                    <button type="button" className="btn sm" onClick={() => markReturned(r.id)}>Mark returned</button>
                  </div>
                </div>
              ))}
            </div>
          );
        })
      )}

      {tab === 'Equipment' && returned.length > 0 && (
        <div className="no-print">
          <div className="sec-h" style={{ marginTop: '30px' }}><h2 style={{ fontSize: '21px' }}>Returned</h2></div>
          {returned.map((r) => (
            <div className="rrow" key={r.id}>
              <div className="rn" style={{ width: 'auto', fontSize: '13px' }}>#{r.id}</div>
              <div className="rt">
                <b>{r.projectCode} · {r.projectTitle}</b>
                <small>
                  {r.items.map((it) => `${it.qty} × ${it.name}`).join(' · ')} — returned {fmtTime(r.returnedAt!)}
                </small>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
