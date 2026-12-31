import { useState } from 'react';
import { normalizeEmail, projectCode, INSTITUTIONS, SKILLS, type Phase } from '../../../shared/constants';
import { api, errMsg, type Me, type Project } from '../api';
import { Msg } from '../components/Msg';
import { useFlash } from '../useFlash';

interface Props {
  assisted?: false;
  on: boolean;
  projectPrompt: boolean;
  team?: Project;
  phase: Phase;
  me: Me;
  onRegistered: (me: Me) => Promise<void> | void;
  onSignOut: () => Promise<void>;
  goProjects: () => void;
}

export interface Participant {
  id: number;
  name: string;
  email: string;
  college: string;
  major: string;
  skills: string[];
  diet: string;
  teamId: number | null;
  verified: boolean;
}

interface AssistedProps {
  participant?: Participant;
  teams?: { id: number; title: string; size: number; cap: number }[];
  onCancel?: () => void;
  assisted: true;
  phase: Phase;
  onCreated: () => Promise<void>;
}

export function Register(props: Props | AssistedProps) {
  const { phase, assisted } = props;
  const { on = true, projectPrompt, team, me, goProjects } = assisted ? {} : props;
  const editing = assisted ? props.participant : undefined;
  const [teamId, setTeamId] = useState(editing?.teamId ?? null);
  const teams = assisted ? props.teams : undefined;
  const target = teams?.find(team => team.id === teamId);
  const [msg, flash] = useFlash();
  const [name, setName] = useState(editing?.name ?? '');
  const [email, setEmail] = useState(editing?.email ?? '');
  const [college, setCollege] = useState(editing?.college ?? '');
  const [major, setMajor] = useState(editing?.major ?? '');
  const [diet, setDiet] = useState(editing?.diet ?? '');
  const [ai, setAi] = useState(false);
  const [waiver, setWaiver] = useState(false);
  const [skills, setSkills] = useState<Record<string, boolean>>(
    () => Object.fromEntries((editing?.skills ?? []).map(skill => [skill, true])),
  );
  const [errs, setErrs] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [justRegistered, setJustRegistered] = useState(false);
  const [linkEmail, setLinkEmail] = useState('');
  const [linkErr, setLinkErr] = useState(false);

  const user = me?.user;
  const open = phase === 'reg' || phase === 'build';
  const needsVerify = !!user && me?.verificationRequired && !user.emailVerified;

  function resetForm() {
    setName('');
    setEmail('');
    setCollege('');
    setMajor('');
    setDiet('');
    setAi(false);
    setWaiver(false);
    setSkills({});
    setErrs({});
  }

  async function register() {
    if (busy) return;
    const e = {
      name: name.trim() === '',
      email: !normalizeEmail(email.trim()),
      college: college === '',
    };
    setErrs(e);
    if (e.name || e.email || e.college) {
      flash('Name, a valid email address, and an institution are required.', true);
      return;
    }
    if (!editing && (!ai || !waiver)) {
      flash('You need to accept the AI credit policy and the waiver.', true);
      return;
    }
    setBusy(true);
    try {
      const profile = {
        name: name.trim(),
        email: email.trim(),
        college,
        major: major.trim(),
        skills: SKILLS.filter((s) => skills[s]),
        diet: diet.trim(),
      };
      if (props.assisted && editing) {
        await api(`/admin/participants/${editing.id}`, 'PUT', {
          ...profile,
          assignment: editing.teamId === teamId ? undefined : { from: editing.teamId, to: teamId },
        });
        await props.onCreated();
        return;
      }
      const body = { ...profile, aiPolicy: true, waiver: true };
      if (props.assisted) {
        await api('/admin/participants', 'POST', body);
        resetForm();
        flash(`Verified account created for ${body.name}.`);
        await props.onCreated();
      } else {
        const res = await api<Me>('/register', 'POST', body);
        resetForm();
        setJustRegistered(true);
        flash('Registration accepted.');
        await props.onRegistered(res);
      }
    } catch (err) {
      flash(errMsg(err), true);
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      if (!props.assisted) await props.onSignOut();
      resetForm();
      setJustRegistered(false);
    } catch (err) {
      flash(errMsg(err), true);
    }
  }

  async function sendLink() {
    const v = linkEmail.trim();
    if (!normalizeEmail(v)) {
      setLinkErr(true);
      flash('Enter the email you registered with.', true);
      return;
    }
    setLinkErr(false);
    try {
      await api('/auth/link', 'POST', { email: v });
      setLinkEmail('');
      flash('If that email is registered, a sign-in link is on its way.');
    } catch (err) {
      flash(errMsg(err), true);
    }
  }

  return (
    <section className={'view' + (on ? ' on' : '')} id="v-reg">
      <div className="sec-h">
        <h2>{editing ? 'Edit participant' : assisted ? 'Register a participant' : user ? 'My account' : 'Register'}</h2>
        {!user && projectPrompt && <div className="msg ok" role="alert">
          {open ? 'Register or sign in before you can post or join a project.' : 'Project changes are closed.'}
        </div>}
        {editing && <p>Editing {editing.name}. Changing the email transfers sign-in access to the new address and invalidates existing sessions and links.</p>}
        {assisted && !editing && <p>Confirm the participant’s consent below. Their account will be verified immediately. They can request a sign-in link with this email.</p>}
        {!assisted && !user && <button className="btn w sm" onClick={() => document.getElementById('f-link-email')?.focus()}>Already registered? Sign in ↓</button>}
        {!assisted && !user && <p>Two minutes. You do not need a team or an idea yet — you can pick both up in the first networking session.</p>}
      </div>
      <Msg id="regMsg" state={msg} />

      {!user && !open && (
        <div className="locked">
          <div className="lk">🔒</div>
          <h3>Registration is closed</h3>
          <p>
            {assisted ? 'Registration is available during registration and build.' : phase === 'vote'
              ? 'Teams are locked once voting starts. Already registered? Get a sign-in link below to vote.'
              : 'The event is over — thanks for coming. Already registered? You can still sign in below.'}
          </p>
        </div>
      )}

      {!user && open && (
        <div id="regFormWrap" className="card">
          {editing && teams && (
            <div className="field">
              <label className="lb" htmlFor="f-team">Team</label>
              <select id="f-team" value={teamId ?? ''} disabled={!editing.verified}
                onChange={e => setTeamId(e.target.value ? Number(e.target.value) : null)}>
                <option value="">No team</option>
                {teams.map(t => (
                  <option key={t.id} value={t.id} disabled={t.id !== editing.teamId && t.size >= t.cap}>
                    {projectCode(t.id)} · {t.title} ({t.size}/{t.cap}){t.size >= t.cap ? ' · Full' : ''}
                  </option>
                ))}
              </select>
              {!editing.verified && <p>Verify this participant before assigning a team.</p>}
              {target && teamId !== editing.teamId && <p role="status">
                Saving adds this participant directly and clears pending join requests.
                {target.size === 0 && ' As the first member, they become the project creator and review join requests.'}
              </p>}
            </div>
          )}
          <div className="grid2">
            <div className="field">
              <label className="lb" htmlFor="f-name">Full name</label>
              <input type="text" id="f-name" placeholder="Ada Lovelace" maxLength={80} autoComplete="name"
                className={errs.name ? 'err' : undefined} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
            <div className="field">
              <label className="lb" htmlFor="f-email">Email</label>
              <input type="email" id="f-email" placeholder="you@example.com" maxLength={254} autoComplete="email"
                className={errs.email ? 'err' : undefined} value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
          </div>
          <div className="grid2">
            <div className="field">
              <label className="lb" htmlFor="f-college">Institution</label>
              <select id="f-college" className={errs.college ? 'err' : undefined} value={college}
                onChange={(e) => setCollege(e.target.value)}>
                <option value="">Select…</option>
                {INSTITUTIONS.map((i) => <option key={i} value={i}>{i}</option>)}
              </select>
            </div>
            <div className="field">
              <label className="lb" htmlFor="f-major">Major / field</label>
              <input type="text" id="f-major" placeholder="Neuroscience" maxLength={80} value={major}
                onChange={(e) => setMajor(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="lb" id="skills-lb">What do you bring? (pick any)</label>
            <div className="chips" id="skillChips" role="group" aria-labelledby="skills-lb">
              {SKILLS.map((s) => (
                <button key={s} type="button" className={'chip' + (skills[s] ? ' on' : '')} aria-pressed={!!skills[s]}
                  onClick={() => setSkills((o) => ({ ...o, [s]: !o[s] }))}>
                  {s}
                </button>
              ))}
            </div>
          </div>
          <div className="field">
            <label className="lb" htmlFor="f-diet">Dietary needs for lunch</label>
            <input type="text" id="f-diet" placeholder="Vegetarian, none, etc." maxLength={120} value={diet}
              onChange={(e) => setDiet(e.target.value)} />
          </div>
          {!editing && <>
          <label className="check">
            <input type="checkbox" id="f-ai" checked={ai} onChange={(e) => setAi(e.target.checked)} />
            <span><b>AI credit policy</b>I will credit every AI tool I use in my submission.</span>
          </label>
          <label className="check">
            <input type="checkbox" id="f-waiver" checked={waiver} onChange={(e) => setWaiver(e.target.checked)} />
            <span><b>Waiver &amp; photo release</b>I accept the event waiver and agree to photographs during the closing session.</span>
          </label>
          </>}
          <div style={{ display: 'flex', gap: '11px', flexWrap: 'wrap', marginTop: '6px' }}>
            <button type="button" className="btn p" id="btnReg" disabled={busy} onClick={register}>
              {editing ? 'Save changes' : assisted ? 'Create verified account' : 'Submit registration'}
            </button>
            {assisted && editing && <button type="button" className="btn w" disabled={busy} onClick={props.onCancel}>Cancel</button>}
          </div>
        </div>
      )}
      {assisted && editing && !open && <button className="btn w" onClick={props.onCancel}>Back to registrations</button>}

      {user && (
        <div id="regDone" className="card profile">
          <span className="tag">Signed in</span>
          <h3>{user.name}</h3>
          <p>{user.college} · {user.major}</p>
          <dl>
            <dt>Email</dt><dd>{user.email}</dd>
            <dt>Verification</dt><dd>{needsVerify ? 'Pending' : 'Email verified'}</dd>
            <dt>My team</dt><dd>{team ? team.title : user.projectId ? 'Loading team…' : 'No team yet'}</dd>
          </dl>
          {needsVerify && <p id="regDoneTxt" role="status">
            {justRegistered ? 'Registration saved. ' : ''}Check your inbox and confirm your email to access projects, equipment and voting.
          </p>}
          <div className="chips">
            {!needsVerify && <button type="button" className="btn p" onClick={goProjects}>{team || !open ? 'View projects' : 'Find a team'} →</button>}
            <button type="button" className="btn w" id="btnReset" onClick={handleSignOut}>Sign out</button>
          </div>
        </div>
      )}

      {!assisted && (!user || needsVerify) && (
        <div className="card" style={{ marginTop: '20px', background: '#FBFAFF' }}>
          <h3 style={{ fontSize: '17px', textTransform: 'uppercase', marginBottom: '10px' }}>
            {user ? 'Confirm your email or get a new link' : 'Already registered?'}
          </h3>
          {user && needsVerify && <p className="resend-help">Enter the same email you registered with. We’ll send a fresh confirmation link.</p>}
          <div style={{ display: 'flex', gap: '11px', flexWrap: 'wrap', alignItems: 'center' }}>
            <div style={{ flex: 1, minWidth: '220px' }}>
              <label className="lb" htmlFor="f-link-email">Email</label>
              <input type="email" id="f-link-email" placeholder="you@example.com" maxLength={254} autoComplete="email"
                className={linkErr ? 'err' : undefined} value={linkEmail}
                onChange={(e) => setLinkEmail(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void sendLink(); }} />
            </div>
            <button type="button" className="btn w sm" style={{ alignSelf: 'flex-end' }} onClick={sendLink}>
              Email me a sign-in link
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
