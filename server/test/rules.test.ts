import { loadPublicState } from '../src/routes/public.js';
import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import {
  assertCleanError,
  endPool,
  pool,
  resetDb,
  seedProject,
  seedUser,
  setPhase,
  startApp,
  validRegistration,
  tokenFromLink,
  type TestApp,
} from './helpers.js';

let app: TestApp;
beforeEach(async () => {
  app = await startApp({ REQUIRE_VERIFIED_EMAIL_TO_VOTE: 'false' });
  await resetDb();
});
afterEach(() => app.close());
after(endPool);

const newProject = (over: Record<string, unknown> = {}) => ({
  title: 'Solar Sensor Net',
  blurb: 'Tiny sensors,\n big data.',
  fields: ['cs', 'env'],
  cap: 3,
  need: 'a biologist',
  ...over,
});

const count = async (sql: string, params: unknown[] = []) => Number((await pool().query(sql, params)).rows[0].n);

type Participant = Awaited<ReturnType<typeof seedUser>>;
async function prepareApproval(owner: Participant, applicant: Participant, pid: number) {
  const request = await applicant.client.post(`/api/projects/${pid}/join`, {});
  assert.equal(request.status, 200);
  return () => owner.client.post(`/api/projects/${pid}/requests/${request.json.requestId}/approve`, {});
}

describe('phase gating table', () => {
  const PHASES = ['reg', 'build', 'vote', 'result'] as const;
  const allowed: Record<string, readonly string[]> = {
    create: ['reg', 'build'],
    join: ['reg', 'build'],
    leave: ['reg', 'build'],
    equipment: ['reg', 'build'],
    ballot: ['vote'],
    results: ['result'],
  };
  for (const phase of PHASES) {
    test(`phase=${phase}`, async () => {
      await resetDb();
      const creator = await seedUser(app);
      const joiner = await seedUser(app);
      const member = await seedUser(app);
      const voter = await seedUser(app);
      const other = await seedProject({ members: [member.id, (await seedUser(app)).id], cap: 5 });
      const other2 = await seedProject({ cap: 5 });
      await pool().query('INSERT INTO equipment_requests (project_id) VALUES ($1)', [other]);
      await setPhase(phase);
      const expect = (action: string, status: number, okStatus: number) => {
        const want = allowed[action]!.includes(phase) ? okStatus : 403;
        assert.equal(status, want, `${action} in ${phase}: got ${status}`);
      };
      expect('create', (await creator.client.post('/api/projects', newProject())).status, 201);
      expect('join', (await joiner.client.post(`/api/projects/${other}/join`, {})).status, 200);
      expect('equipment', (await member.client.post('/api/equipment/requests', { items: { led: 1 } })).status, 201);
      // Leave: use a second member so the project with equipment survives.
      const leaver = await seedUser(app);
      await pool().query('UPDATE users SET project_id = $1 WHERE id = $2', [other2, leaver.id]);
      expect('leave', (await leaver.client.post(`/api/projects/${other2}/leave`, {})).status, 200);
      expect('ballot', (await voter.client.post('/api/ballot', { projectIds: [other] })).status, 201);
      expect('results', (await app.client().get('/api/results')).status, 200);
      // Sign-in link, logout always allowed.
      assert.equal((await app.client().post('/api/auth/link', { email: `x-${phase}@kenyon.edu` })).status, 200);
      assert.equal((await voter.client.post('/api/auth/logout', {})).status, 200);
      // Admin can change phase and mark equipment returned in any phase.
      const admin = await app.admin();
      const reqId = (await pool().query('SELECT id FROM equipment_requests ORDER BY id LIMIT 1')).rows[0].id;
      assert.equal((await admin.post(`/api/admin/requests/${reqId}/return`, {})).status, 200);
      assert.equal((await admin.put('/api/admin/phase', { phase })).status, 200);
    });
  }
});

describe('projects', () => {
  test('create: signed in, ≥2 distinct fields, creator auto-joins, validation', async () => {
    assert.equal((await app.client().post('/api/projects', newProject())).status, 401);
    const u = await seedUser(app);
    for (const over of [
      { fields: ['cs'] },
      { fields: ['cs', 'cs'] },
      { fields: [] },
      { fields: ['cs', 'nope'] },
      { cap: 1 },
      { cap: 6 },
      { cap: 2.5 },
      { title: '' },
      { title: 'x'.repeat(81) },
      { blurb: 'x'.repeat(281) },
      { blurb: '' },
      { need: 'x'.repeat(121) },
      { title: 'bad\u0000title' },
    ]) {
      const r = await u.client.post('/api/projects', newProject(over));
      assert.equal(r.status, 400, `${JSON.stringify(over).slice(0, 40)} -> ${r.status}`);
      assertCleanError(r);
    }
    assert.equal(await count('SELECT count(*) n FROM projects'), 0);
    const r = await u.client.post('/api/projects', newProject());
    assert.equal(r.status, 201, r.text);
    assert.match(r.json.code, /^P-\d{2,}$/);
    const me = await u.client.get('/api/me');
    assert.equal(me.json.user.projectId, r.json.id);
    const st = await app.client().get('/api/state');
    const p = st.json.projects.find((x: { id: number }) => x.id === r.json.id);
    assert.equal(p.blurb, 'Tiny sensors, big data.', 'newlines collapsed');
    assert.equal(p.members.length, 1);
    // One team per user: creating a second project fails and leaves no orphan.
    const again = await u.client.post('/api/projects', newProject({ title: 'Second' }));
    assert.equal(again.status, 409);
    assert.equal(await count('SELECT count(*) n FROM projects'), 1);
  });

  test('mutation limits are isolated by verified account', async () => {
    const a = await seedUser(app);
    const b = await seedUser(app);
    for (let i = 0; i < 30; i++) assert.equal((await a.client.post('/api/projects', {})).status, 400);
    assert.equal((await a.client.post('/api/projects', newProject())).status, 429);
    assert.equal((await b.client.post('/api/projects', newProject())).status, 201);
  });

  test('join/leave basics', async () => {
    const a = await seedUser(app);
    const b = await seedUser(app);
    const pid = await seedProject({ members: [a.id], cap: 2 });
    const pid2 = await seedProject({ cap: 5, members: [(await seedUser(app)).id] });
    assert.equal((await app.client().post(`/api/projects/${pid}/join`, {})).status, 401);
    assert.equal((await b.client.post(`/api/projects/99999/join`, {})).status, 404);
    const approve = await prepareApproval(a, b, pid);
    assert.equal((await approve()).status, 200);
    assert.equal((await b.client.post(`/api/projects/${pid2}/join`, {})).status, 409, 'already on a team');
    const c = await seedUser(app);
    const full = await c.client.post(`/api/projects/${pid}/join`, {});
    assert.equal(full.status, 409, 'team full');
    assertCleanError(full);
    assert.equal((await c.client.post(`/api/projects/${pid}/leave`, {})).status, 403, 'not a member');
    assert.equal((await b.client.post(`/api/projects/${pid}/leave`, {})).status, 200);
    assert.equal(await count('SELECT count(*) n FROM projects WHERE id = $1', [pid]), 1, 'still has a member');
    const last = await a.client.post(`/api/projects/${pid}/leave`, {});
    assert.equal(last.status, 200);
    assert.equal(last.json.deleted, true);
    assert.equal(await count('SELECT count(*) n FROM projects WHERE id = $1', [pid]), 0, 'empty project deleted');
  });

  test('a two-person team must return active equipment before a member leaves', async () => {
    const a = await seedUser(app);
    const mate = await seedUser(app);
    const pid = await seedProject({ members: [a.id, mate.id] });
    const order = await a.client.post('/api/equipment/requests', { items: { esp32: 2 } });
    assert.equal(order.status, 201);
    const leave = () => mate.client.post(`/api/projects/${pid}/leave`, {});
    assert.equal((await leave()).status, 409);
    assert.equal(await count('SELECT count(*) n FROM users WHERE project_id = $1', [pid]), 2);
    const admin = await app.admin();
    assert.equal((await admin.post(`/api/admin/requests/${order.json.id}/return`, {})).status, 200);
    assert.equal((await leave()).status, 200);
  });

  test('team cap holds under 10 concurrent approvals (cap 2, 1 existing member)', async () => {
    const owner = await seedUser(app);
    const pid = await seedProject({ members: [owner.id], cap: 2 });
    const users = await Promise.all(Array.from({ length: 10 }, () => seedUser(app)));
    const approvals = await Promise.all(users.map(u => prepareApproval(owner, u, pid)));
    const results = await Promise.all(approvals.map(approve => approve()));
    const statuses = results.map((r) => r.status).sort();
    assert.equal(statuses.filter((s) => s === 200).length, 1, statuses.join(','));
    assert.equal(statuses.filter((s) => s === 409).length, 9, statuses.join(','));
    assert.equal(await count('SELECT count(*) n FROM users WHERE project_id = $1', [pid]), 2);
  });

  test('team cap holds under 12 concurrent approvals (cap 5, 1 existing member)', async () => {
    const owner = await seedUser(app);
    const pid = await seedProject({ cap: 5, members: [owner.id] });
    const users = await Promise.all(Array.from({ length: 12 }, () => seedUser(app)));
    const approvals = await Promise.all(users.map(u => prepareApproval(owner, u, pid)));
    const results = await Promise.all(approvals.map(approve => approve()));
    assert.equal(results.filter((r) => r.status === 200).length, 4);
    assert.equal(await count('SELECT count(*) n FROM users WHERE project_id = $1', [pid]), 5);
  });

  test('one user joining many teams concurrently lands on exactly one', async () => {
    const u = await seedUser(app);
    const owners = await Promise.all(Array.from({ length: 6 }, () => seedUser(app)));
    const decisions = await Promise.all(owners.map(async owner => {
      const pid = await seedProject({ members: [owner.id] });
      return prepareApproval(owner, u, pid);
    }));
    const results = await Promise.all(decisions.map(decide => decide()));
    assert.equal(await count('SELECT count(*) n FROM join_requests'), 0);
    assert.equal(results.filter((r) => r.status === 200).length, 1, results.map((r) => r.status).join(','));
    assert.equal(await count('SELECT count(*) n FROM users WHERE project_id IS NOT NULL AND id = $1', [u.id]), 1);
  });

  test('one user creating projects concurrently ends with exactly one project', async () => {
    const u = await seedUser(app);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => u.client.post('/api/projects', newProject({ title: `P${i}` }))),
    );
    assert.equal(results.filter((r) => r.status === 201).length, 1, results.map((r) => r.status).join(','));
    assert.equal(await count('SELECT count(*) n FROM projects'), 1, 'no orphan projects');
  });
});

describe('equipment', () => {
  test('solo projects can recruit but cannot order equipment, receive votes or rank', async () => {
    const owner = await seedUser(app);
    const voter = await seedUser(app);
    const id = await seedProject({ members: [owner.id] });
    assert.equal((await owner.client.post('/api/equipment/requests', { items: { led: 1 } })).status, 403);
    await setPhase('vote');
    assert.equal((await voter.client.post('/api/ballot', { projectIds: [id] })).status, 403);
    await setPhase('result');
    assert.deepEqual((await voter.client.get('/api/results')).json, []);
  });

  test('requires sign-in and a team; validates keys and quantities', async () => {
    assert.equal((await app.client().post('/api/equipment/requests', { items: { led: 1 } })).status, 401);
    const solo = await seedUser(app);
    const r = await solo.client.post('/api/equipment/requests', { items: { led: 1 } });
    assert.equal(r.status, 403);
    assertCleanError(r);
    const a = await seedUser(app);
    await seedProject({ members: [a.id, (await seedUser(app)).id] });
    for (const items of [{}, { nope: 1 }, { led: 0 }, { led: 1000 }, { LED: 1 }, { 'led; DROP TABLE users': 1 }]) {
      const x = await a.client.post('/api/equipment/requests', { items });
      assert.equal(x.status, 400, `${JSON.stringify(items)} -> ${x.status}`);
      assertCleanError(x);
    }
    const ok = await a.client.post('/api/equipment/requests', { items: { led: 3, esp32: 2 } });
    assert.equal(ok.status, 201, ok.text);
    const st = await app.client().get('/api/state');
    const byKey = Object.fromEntries(st.json.equipment.map((e: { key: string }) => [e.key, e]));
    assert.equal(byKey.led.available, byKey.led.stock - 3);
    assert.equal(byKey.esp32.available, byKey.esp32.stock - 2);
    const tooMany = await a.client.post('/api/equipment/requests', { items: { mic: 9 } });
    assert.equal(tooMany.status, 409);
    assert.match(tooMany.json.error, /5 pieces/);
  });

  test('the five-piece limit is shared across teammates and released on return', async () => {
    const a = await seedUser(app);
    const b = await seedUser(app);
    const other = await seedUser(app);
    await seedProject({ members: [a.id, b.id] });
    await seedProject({ members: [other.id, (await seedUser(app)).id] });
    const path = '/api/equipment/requests';
    const first = await a.client.post(path, { items: { led: 2, mic: 1 } });
    assert.equal(first.status, 201);
    assert.equal((await b.client.post(path, { items: { led: 2 } })).status, 201);
    const held = async (client: typeof a.client) => (await client.get('/api/me')).json.user.equipment;
    const items = await held(b.client);
    assert.deepEqual(items, await held(a.client));
    assert.deepEqual(items.map((i: { qty: number }) => i.qty).sort(), [1, 4]);
    assert.deepEqual(await held(other.client), []);
    assert.equal((await b.client.post(path, { items: { usb: 1 } })).status, 409);
    assert.equal((await other.client.post(path, { items: { usb: 1 } })).status, 201);
    await (await app.admin()).post(`/api/admin/requests/${first.json.id}/return`, {});
    assert.deepEqual((await held(a.client)).map((i: { qty: number }) => i.qty), [2]);
    assert.equal((await b.client.post(path, { items: { usb: 3 } })).status, 201);
  });

  test('simultaneous orders for different equipment cannot exceed five pieces', async () => {
    const a = await seedUser(app);
    const b = await seedUser(app);
    await seedProject({ members: [a.id, b.id] });
    const path = '/api/equipment/requests';
    const results = await Promise.all([
      a.client.post(path, { items: { led: 3 } }),
      b.client.post(path, { items: { mic: 3 } }),
    ]);
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    assert.equal(await count('SELECT sum(qty) n FROM equipment_request_items'), 3);
  });

  test('returning restores availability (idempotent)', async () => {
    const a = await seedUser(app);
    await seedProject({ members: [a.id, (await seedUser(app)).id] });
    const r = await a.client.post('/api/equipment/requests', { items: { mic: 5 } });
    assert.equal(r.status, 201);
    assert.equal((await a.client.post('/api/equipment/requests', { items: { mic: 1 } })).status, 409);
    const admin = await app.admin();
    const x1 = await admin.post(`/api/admin/requests/${r.json.id}/return`, {});
    const x2 = await admin.post(`/api/admin/requests/${r.json.id}/return`, {});
    assert.equal(x1.status, 200);
    assert.equal(x2.json.returnedAt, x1.json.returnedAt);
    assert.equal((await admin.post('/api/admin/requests/999999/return', {})).status, 404);
    assert.equal((await a.client.post('/api/equipment/requests', { items: { mic: 5 } })).status, 201);
    const list = await admin.get('/api/admin/requests');
    assert.equal(list.json.length, 2);
    assert.ok(list.json.every((q: { projectCode: string; items: unknown[] }) => /^P-/.test(q.projectCode) && q.items.length === 1));
  });

  test('stock never goes negative under concurrent requests', async () => {
    // mic stock = 8. 12 teams each ask for 1 mic + 1 ultra (stock 10) at the same time.
    const teams = [];
    for (let i = 0; i < 12; i++) {
      const u = await seedUser(app);
      await seedProject({ members: [u.id, (await seedUser(app)).id] });
      teams.push(u);
    }
    const results = await Promise.all(teams.map((t) => t.client.post('/api/equipment/requests', { items: { mic: 1, ultra: 1 } })));
    const ok = results.filter((r) => r.status === 201).length;
    assert.equal(ok, 8, results.map((r) => r.status).join(','));
    assert.ok(results.every((r) => r.status === 201 || r.status === 409));
    const used = await count(
      `SELECT COALESCE(sum(i.qty),0) n FROM equipment_request_items i JOIN equipment_requests r ON r.id = i.request_id
        WHERE r.returned_at IS NULL AND i.equipment_key = 'mic'`,
    );
    assert.equal(used, 8);
    const st = await app.client().get('/api/state');
    const mic = st.json.equipment.find((e: { key: string }) => e.key === 'mic');
    assert.equal(mic.available, 0);
    // Opposite lock order in the same instant must not deadlock into a 500.
    const u1 = await seedUser(app);
    const u2 = await seedUser(app);
    await seedProject({ members: [u1.id, (await seedUser(app)).id] });
    await seedProject({ members: [u2.id, (await seedUser(app)).id] });
    const rs = await Promise.all([
      u1.client.post('/api/equipment/requests', { items: { usb: 1, bread: 1, led: 1 } }),
      u2.client.post('/api/equipment/requests', { items: { led: 1, bread: 1, usb: 1 } }),
    ]);
    assert.deepEqual(rs.map((r) => r.status), [201, 201]);
  });

  test('a large single request exceeding stock is rejected atomically', async () => {
    const a = await seedUser(app);
    await seedProject({ members: [a.id, (await seedUser(app)).id] });
    const r = await a.client.post('/api/equipment/requests', { items: { led: 5, mic: 99 } });
    assert.equal(r.status, 409);
    assert.equal(await count('SELECT count(*) n FROM equipment_requests'), 0);
  });
});

describe('ballot', () => {
  async function setup() {
    const voter = await seedUser(app, { verified: true });
    const mate = await seedUser(app);
    const own = await seedProject({ members: [voter.id, mate.id], title: 'Own' });
    const p = [];
    for (let i = 0; i < 4; i++) p.push(await seedProject({ title: `Other ${i}`, members: [(await seedUser(app)).id, (await seedUser(app)).id] }));
    await setPhase('vote');
    return { voter, own, p };
  }

  test('1–3 distinct, not own team, projects must exist, only once', async () => {
    const { voter, own, p } = await setup();
    const bad: unknown[] = [[], [p[0], p[1], p[2], p[3]], [p[0], p[0]], [p[0], `P-${String(p[0]).padStart(2, '0')}`], ['abc'], [0], [-1], [1.5]];
    for (const ids of bad) {
      const r = await voter.client.post('/api/ballot', { projectIds: ids });
      assert.equal(r.status, 400, `${JSON.stringify(ids)} -> ${r.status} ${r.text}`);
      assertCleanError(r);
    }
    assert.equal((await voter.client.post('/api/ballot', { projectIds: [own] })).status, 403);
    assert.equal((await voter.client.post('/api/ballot', { projectIds: [p[0], own] })).status, 403);
    assert.equal((await voter.client.post('/api/ballot', { projectIds: [p[0], 999999] })).status, 404);
    assert.equal(await count('SELECT count(*) n FROM ballots'), 0);
    const ok = await voter.client.post('/api/ballot', { projectIds: [p[0], `P-${String(p[1]).padStart(2, '0')}`, String(p[2])] });
    assert.equal(ok.status, 201, ok.text);
    const again = await voter.client.post('/api/ballot', { projectIds: [p[3]] });
    assert.equal(again.status, 409);
    const me = await voter.client.get('/api/me');
    assert.equal(me.json.user.hasVoted, true);
    assert.deepEqual(me.json.user.votes, [p[0], p[1], p[2]].sort((a, b) => a! - b!));
    assert.equal(await count('SELECT count(*) n FROM ballot_votes'), 3);
  });

  test('unauthenticated ballot is 401', async () => {
    const { p } = await setup();
    assert.equal((await app.client().post('/api/ballot', { projectIds: [p[0]] })).status, 401);
  });

  test('concurrent double-submit records exactly one ballot', async () => {
    const { voter, p } = await setup();
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => voter.client.post('/api/ballot', { projectIds: [p[i % 4]] })),
    );
    const statuses = results.map((r) => r.status);
    assert.equal(statuses.filter((s) => s === 201).length, 1, statuses.join(','));
    assert.ok(statuses.every((s) => s === 201 || s === 409), statuses.join(','));
    assert.equal(await count('SELECT count(*) n FROM ballots'), 1);
    assert.equal(await count('SELECT count(*) n FROM ballot_votes'), 1);
  });

  test('users without a team can vote for anyone', async () => {
    const { p } = await setup();
    const solo = await seedUser(app);
    assert.equal((await solo.client.post('/api/ballot', { projectIds: p.slice(0, 3) })).status, 201);
  });

  test('verified email required even with legacy opt-out', async () => {
    const strict = await startApp({ REQUIRE_VERIFIED_EMAIL_TO_VOTE: 'false' });
    try {
      const { p } = await setup();
      const unverified = await seedUser(strict, { verified: false });
      const r = await unverified.client.post('/api/ballot', { projectIds: [p[0]] });
      assert.equal(r.status, 403);
      assert.equal(r.json.error, 'Confirm your email first — use the link we sent you.');
      const me = await unverified.client.get('/api/me');
      assert.equal(me.json.verificationRequired, true);
      assert.equal(me.json.user.emailVerified, false);
      const verified = await seedUser(strict, { verified: true });
      assert.equal((await verified.client.post('/api/ballot', { projectIds: [p[0]] })).status, 201);
    } finally {
      await strict.close();
    }
  });

  test('verification is mandatory with or without SMTP', async () => {
    const withSmtp = await startApp({ SMTP_URL: 'smtp://localhost:2525', REQUIRE_VERIFIED_EMAIL_TO_VOTE: undefined });
    const without = await startApp({ SMTP_URL: undefined, REQUIRE_VERIFIED_EMAIL_TO_VOTE: undefined });
    try {
      assert.equal((await withSmtp.client().get('/api/me')).json.verificationRequired, true);
      assert.equal((await without.client().get('/api/me')).json.verificationRequired, true);
    } finally {
      await withSmtp.close();
      await without.close();
    }
  });
});

describe('results', () => {
  test('math and ordering: votes desc, then id asc; memberCount correct', async () => {
    const members = await Promise.all(Array.from({ length: 6 }, () => seedUser(app)));
    const p1 = await seedProject({ title: 'One', members: [members[0]!.id, members[1]!.id] });
    const p2 = await seedProject({ title: 'Two', members: [members[2]!.id, (await seedUser(app)).id] });
    const p3 = await seedProject({ title: 'Three', members: [members[3]!.id, members[4]!.id, members[5]!.id] });
    const p4 = await seedProject({ title: 'Four (no votes)' });
    await setPhase('vote');
    const voters = await Promise.all(Array.from({ length: 5 }, () => seedUser(app)));
    // p2: 4 votes, p1: 3 votes, p3: 3 votes (tie with p1 -> lower id first), p4: 0
    const ballots = [
      [p2, p1, p3],
      [p2, p1, p3],
      [p2, p1],
      [p2, p3],
      [],
    ];
    for (let i = 0; i < voters.length; i++) {
      if (!ballots[i]!.length) continue;
      const r = await voters[i]!.client.post('/api/ballot', { projectIds: ballots[i] });
      assert.equal(r.status, 201, r.text);
    }
    // Members also vote (not for their own team).
    assert.equal((await members[0]!.client.post('/api/ballot', { projectIds: [p2] })).status, 201);
    await setPhase('result');
    const r = await app.client().get('/api/results');
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.json.map((x: { id: number; votes: number; memberCount: number; title: string }) => [x.title, x.votes, x.memberCount]),
      [
        ['Two', 5, 2],
        ['One', 3, 2],
        ['Three', 3, 3],
      ],
    );
    assert.ok(p1 < p3 && p4 > 0);
    for (const x of r.json) assert.equal(typeof x.votes, 'number');
  });
});

describe('stats', () => {
  test('students, teams, colleges, seats', async () => {
    const a = await seedUser(app, { college: 'Kenyon College' });
    const b = await seedUser(app, { college: 'Kenyon College' });
    await seedUser(app, { college: 'Oberlin College' });
    await seedProject({ members: [a.id, b.id], cap: 2 }); // 0 seats
    await seedProject({ cap: 4 }); // 4 seats
    const st = await app.client().get('/api/state');
    assert.deepEqual(st.json.stats, { students: 3, teams: 1, colleges: 2, seats: 4 });
  });

  test('empty ideas and solo projects are not formed teams until two verified participants join', async () => {
    const solo = await seedUser(app);
    const pending = await seedUser(app, { verified: false });
    const first = await seedUser(app);
    const second = await seedUser(app);
    const soloProject = await seedProject({ title: 'Solo idea', members: [solo.id, pending.id], cap: 4 });
    const starter = await seedProject({ title: 'Organizer starter idea', cap: 4 });

    const assertState = async (teams: number, seats: number, members: number) => {
      const state = await app.client().get('/api/state');
      assert.equal(state.status, 200, state.text);
      assert.deepEqual(state.json.stats, { students: 3, teams, colleges: 1, seats });
      assert.equal(state.json.projects.length, 2);
      assert.equal(state.json.projects.find((p: { id: number }) => p.id === soloProject).members.length, members);
      assert.equal(state.json.projects.find((p: { id: number }) => p.id === starter).members.length, 0);
    };

    await assertState(0, 7, 1);
    assert.equal((await first.client.post(`/api/projects/${starter}/join`, {})).status, 409);
    const approve = await prepareApproval(solo, second, soloProject);
    await assertState(0, 7, 1);
    assert.equal((await approve()).status, 200);
    await assertState(1, 6, 2);
    assert.equal((await second.client.post(`/api/projects/${soloProject}/leave`, {})).status, 200);
    await assertState(0, 7, 1);
  });
});

describe('private team applications', () => {
  test('only applicants can withdraw and only creators can review pending requests', async () => {
    const owner = await seedUser(app);
    const mate = await seedUser(app);
    const applicant = await seedUser(app, { name: 'Private Applicant', skills: ['Python'] });
    const outsider = await seedUser(app);
    const pid = await seedProject({ members: [owner.id, mate.id] });
    const base = `/api/projects/${pid}`;
    const apply = () => applicant.client.post(base + '/join', {});
    const before = await loadPublicState(pool());
    const first = await apply();
    assert.equal(first.status, 200);
    assert.equal((await apply()).status, 409);
    const me = (await applicant.client.get('/api/me')).json.user;
    assert.equal(me.projectId, null);
    assert.deepEqual(me.pendingProjects, [pid]);
    const review = base + '/requests/' + first.json.requestId;
    const owned = (await owner.client.get('/api/me')).json.user.managedProject;
    assert.deepEqual(owned.applications, [
      { id: first.json.requestId, name: 'Private Applicant', college: 'Kenyon College', skills: ['Python'] },
    ]);
    for (const user of [mate, applicant, outsider]) {
      assert.equal((await user.client.get('/api/me')).json.user.managedProject, null);
      for (const action of ['approve', 'reject']) {
        assert.equal((await user.client.post(review + '/' + action, {})).status, 403);
      }
    }
    assert.equal((await outsider.client.post(base + '/withdraw', {})).status, 404);
    assert.equal((await owner.client.post(base + '/leave', {})).status, 409);
    const { phase, ...publicData } = (await owner.client.get('/api/state')).json;
    assert.equal(phase, 'reg');
    assert.deepEqual(publicData, before);
    assert.equal((await applicant.client.post(base + '/withdraw', {})).status, 200);
    const second = await apply();
    assert.equal(second.status, 200);
    assert.equal((await owner.client.post(review + '/approve', {})).status, 409);
    const current = base + '/requests/' + second.json.requestId;
    assert.equal((await owner.client.post(current + '/reject', {})).status, 200);
    assert.equal((await owner.client.post(current + '/approve', {})).status, 409);
    const after = (await applicant.client.get('/api/me')).json.user;
    assert.deepEqual(after.pendingProjects, []);
    assert.equal(after.projectId, null);
  });

  test('phase and verification are checked again at approval', async () => {
    const owner = await seedUser(app);
    const applicant = await seedUser(app);
    const pid = await seedProject({ members: [owner.id] });
    const base = `/api/projects/${pid}`;
    const pending = await applicant.client.post(base + '/join', {});
    const review = base + '/requests/' + pending.json.requestId;
    for (const phase of ['vote', 'result'] as const) {
      await setPhase(phase);
      assert.equal((await applicant.client.post(base + '/withdraw', {})).status, 403);
      for (const action of ['approve', 'reject']) {
        assert.equal((await owner.client.post(review + '/' + action, {})).status, 403);
      }
    }
    await setPhase('build');
    await pool().query('UPDATE users SET email_verified_at = NULL WHERE id = $1', [applicant.id]);
    assert.equal((await owner.client.post(review + '/approve', {})).status, 409);
    await pool().query('UPDATE users SET email_verified_at = now() WHERE id = $1', [applicant.id]);
    assert.equal((await owner.client.post(review + '/approve', {})).status, 200);
    assert.equal((await applicant.client.get('/api/me')).json.user.projectId, pid);
  });
});

test('admin registration stores a normal verified participant without issuing a session or confirmation', async () => {
  const path = '/api/admin/participants';
  const body = validRegistration();
  const participant = await seedUser(app);
  assert.equal((await participant.client.post(path, body)).status, 401);
  const admin = await app.admin();
  assert.equal((await admin.post(path, { ...body, waiver: false })).status, 400);
  assert.equal((await admin.post(path, body)).status, 201);
  assert.equal((await admin.post(path, body)).status, 409);
  assert.equal(app.mails.length, 0);
  assert.equal(await count('SELECT count(*) n FROM login_tokens'), 0);
  assert.equal((await admin.get('/api/me')).json.user, null);
  const row = (await pool().query(
    `SELECT name, email, college, major, skills, diet, accepted_ai_policy AS "aiPolicy", accepted_waiver AS waiver
       FROM users WHERE email = $1 AND email_verified_at IS NOT NULL`, [body.email],
  )).rows[0];
  assert.deepEqual(row, body);
  const client = app.client();
  await client.post('/api/auth/link', { email: body.email });
  assert.equal(app.mails[0]!.kind, 'signin');
  assert.equal((await client.post('/api/auth/redeem', { token: tokenFromLink(app.mails[0]!.link) })).status, 200);
  assert.equal((await client.post('/api/projects', newProject())).status, 201);
  await setPhase('vote');
  assert.equal((await admin.post(path, validRegistration())).status, 403);
});

test('admin edits preserve membership and verification and revoke access only on email changes', async () => {
  const user = await seedUser(app);
  const other = await seedUser(app, { verified: false });
  const team = await seedProject({ members: [user.id] });
  const admin = await app.admin();
  const path = '/api/admin/participants/' + user.id;
  const profile = { name: 'Updated Participant', email: user.email, college: 'Oberlin College',
    major: 'Music', skills: ['Audio'], diet: 'private diet' };
  for (const client of [app.client(), user.client]) {
    assert.equal((await client.get(path)).status, 401);
    assert.equal((await client.put(path, profile)).status, 401);
  }
  assert.equal((await admin.put(path, { ...profile, verified: true })).status, 400);
  assert.equal((await admin.put(path, { ...profile, college: 'unknown' })).status, 400);
  assert.equal((await admin.put(path, { ...profile, email: other.email })).status, 409);
  await app.client().post('/api/auth/link', { email: user.email });
  const token = tokenFromLink(app.mails[0]!.link);
  await app.client().get('/api/state');
  assert.equal((await admin.put(path, profile)).status, 200);
  assert.deepEqual((await admin.get(path)).json, { id: user.id, ...profile, teamId: team, verified: true });
  const state = await app.client().get('/api/state');
  assert.equal(state.json.projects[0].members[0].name, profile.name);
  assert.doesNotMatch(state.text, /private diet/);
  assert.equal((await user.client.get('/api/me')).json.user.projectId, team);
  await setPhase('build');
  const updated = { ...profile, email: 'NewAddress@example.com' };
  assert.equal((await admin.put(path, updated)).status, 200);
  assert.equal((await user.client.get('/api/me')).json.user, null);
  assert.equal((await app.client().post('/api/auth/redeem', { token })).status, 400);
  const person = (await admin.get('/api/admin/overview')).json.people.find((p: {id: number}) => p.id === user.id);
  assert.equal(person.email, updated.email.toLowerCase());
  assert.equal(person.verified, true);
  assert.equal(person.teamId, team);
  for (const phase of ['vote', 'result'] as const) {
    await setPhase(phase);
    assert.equal((await admin.put(path, profile)).status, 403);
  }
});

describe('organizer team assignment', () => {
  const path = (u: Participant) => '/api/admin/participants/' + u.id;
  const edit = (u: Participant, from: number | null, to: number | null) => ({
    name: 'Assigned student', email: u.email, college: 'Kenyon College', skills: [], major: 'Physics',
    diet: '', assignment: { from, to },
  });

  test('assign, move and remove atomically, including creator and equipment safeguards', async () => {
    const admin = await app.admin();
    const a = await seedUser(app);
    const b = await seedUser(app);
    const owner = await seedUser(app);
    const team = await seedProject({ members: [owner.id] });
    const empty = await seedProject();
    assert.equal((await a.client.post(`/api/projects/${team}/join`, {})).status, 200);
    assert.equal((await a.client.put(path(a), edit(a, null, empty))).status, 401);
    assert.equal((await admin.put(path(a), edit(a, null, empty))).status, 200);
    const me = (await a.client.get('/api/me')).json.user;
    assert.equal(me.managedProject.id, empty);
    assert.deepEqual(me.pendingProjects, []);
    assert.equal((await admin.put(path(a), edit(a, null, team))).status, 409);
    assert.equal((await admin.put(path(b), edit(b, null, empty))).status, 200);
    assert.equal((await admin.put(path(a), edit(a, empty, team))).status, 409);
    assert.equal((await admin.get(path(a))).json.teamId, empty);
    const request = await a.client.post('/api/equipment/requests', { items: { led: 1 } });
    assert.equal(request.status, 201);
    assert.equal((await admin.put(path(b), edit(b, empty, team))).status, 409);
    assert.equal((await admin.get(path(b))).json.teamId, empty);
    await admin.post(`/api/admin/requests/${request.json.id}/return`, {});
    await setPhase('build');
    assert.equal((await admin.put(path(b), edit(b, empty, team))).status, 200);
    assert.equal((await admin.get(path(b))).json.teamId, team);
    assert.equal((await admin.put(path(a), edit(a, empty, null))).status, 200);
    assert.equal((await admin.get(path(a))).json.teamId, null);
    assert.equal(await count('SELECT count(*) n FROM projects WHERE id = $1 AND created_by IS NULL', [empty]), 1);
    assert.equal((await owner.client.get('/api/me')).json.user.managedProject.id, team);
  });

  test('requires verification and open phase, serializes assignments competing for the last seat', async () => {
    const admin = await app.admin();
    const pending = await seedUser(app, { verified: false });
    const a = await seedUser(app);
    const b = await seedUser(app);
    const team = await seedProject({ cap: 2, members: [(await seedUser(app)).id] });
    const assign = (u: Participant) => admin.put(path(u), edit(u, null, team));
    assert.equal((await assign(pending)).status, 409);
    assert.equal((await admin.put(path(a), edit(a, null, 99999))).status, 404);
    for (const phase of ['vote', 'result'] as const) {
      await setPhase(phase);
      assert.equal((await assign(a)).status, 403);
    }
    await setPhase('reg');
    const results = await Promise.all([assign(a), assign(b)]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(await count('SELECT count(*) n FROM users WHERE project_id = $1', [team]), 2);
  });
});

describe('organizer project editor', () => {
  const path = '/api/admin/projects';
  const draft = (members: number[] = []) => newProject({ memberIds: members, ownerId: members[0] ?? null });

  test('admin creates and edits a roster, transfers ownership, and protects private data and stale edits', async () => {
    const admin = await app.admin();
    const a = await seedUser(app);
    const b = await seedUser(app);
    const c = await seedUser(app);
    const body = draft([a.id, b.id]);
    assert.equal((await app.client().post(path, body)).status, 401);
    assert.equal((await a.client.post(path, body)).status, 401);
    const created = await admin.post(path, body);
    assert.equal(created.status, 201, created.text);
    const id = created.json.id;
    const url = path + '/' + id;
    const getTeam = async () => (await admin.get('/api/admin/overview')).json.teams.find((t: { id: number }) => t.id === id);
    const team = await getTeam();
    assert.deepEqual(team.memberIds, [a.id, b.id]);
    assert.equal(team.ownerId, a.id);
    const changes = { ...draft([b.id, c.id]), version: team.version, title: 'Revised', cap: 2, need: 'Audio' };
    assert.equal((await a.client.put(url, changes)).status, 401);
    assert.equal((await c.client.post(`/api/projects/${id}/join`, {})).status, 200);
    await app.client().get('/api/state');
    const saved = await admin.put(url, changes);
    assert.equal(saved.status, 200, saved.text);
    assert.equal((await a.client.get('/api/me')).json.user.projectId, null);
    assert.equal((await b.client.get('/api/me')).json.user.managedProject.id, id);
    assert.deepEqual((await c.client.get('/api/me')).json.user.pendingProjects, []);
    const pub = (await app.client().get('/api/state')).json.projects[0];
    assert.equal(pub.title, changes.title);
    assert.equal(pub.members.length, 2);
    assert.equal(pub.need, 'Audio');
    assert.equal(pub.ownerId, undefined);
    assert.equal(pub.memberIds, undefined);
    assert.equal(pub.version, undefined);
    assert.equal((await admin.put(url, changes)).status, 409);
    const latest = await getTeam();
    await c.client.post(`/api/projects/${id}/leave`, {});
    assert.equal((await admin.put(url, { ...changes, version: latest.version })).status, 409);
  });

  test('validates membership, ownership, fields, cap, phase and equipment before committing', async () => {
    const admin = await app.admin();
    const a = await seedUser(app);
    const b = await seedUser(app);
    const c = await seedUser(app);
    const pending = await seedUser(app, { verified: false });
    for (const body of [
      { ...draft(), fields: ['cs'] }, draft([a.id, a.id]), { ...draft([a.id]), ownerId: b.id },
      { ...draft([a.id, b.id, c.id]), cap: 2 },
    ]) assert.equal((await admin.post(path, body)).status, 400);
    assert.equal((await admin.post(path, draft([pending.id]))).status, 409);
    assert.equal(await count('SELECT count(*) n FROM projects'), 0);
    await setPhase('build');
    const id = await seedProject({ members: [a.id, b.id] });
    const url = path + '/' + id;
    const team = (await admin.get('/api/admin/overview')).json.teams[0];
    const change = { ...draft([a.id]), version: team.version };
    assert.equal((await a.client.post('/api/equipment/requests', { items: { led: 1 } })).status, 201);
    assert.equal((await admin.put(url, change)).status, 409);
    assert.equal((await b.client.get('/api/me')).json.user.projectId, id);
    assert.equal((await admin.get('/api/admin/overview')).json.teams[0].title, team.title);
    assert.equal((await admin.put(url, { ...change, memberIds: [a.id, c.id] })).status, 200);
    for (const phase of ['vote', 'result'] as const) {
      await setPhase(phase);
      assert.equal((await admin.post(path, draft())).status, 403);
      assert.equal((await admin.put(url, change)).status, 403);
    }
  });

  test('competing projects cannot claim the same participant', async () => {
    const admin = await app.admin();
    const user = await seedUser(app);
    const results = await Promise.all([1, 2].map(() => admin.post(path, draft([user.id]))));
    assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    assert.equal(await count('SELECT count(*) n FROM projects'), 1);
  });
});

describe('per-team join request availability', () => {
  test('only the verified creator can toggle the participant control, preserving pending requests', async () => {
    const owner = await seedUser(app);
    const mate = await seedUser(app);
    const a = await seedUser(app);
    const b = await seedUser(app);
    const unverified = await seedUser(app, { verified: false });
    const id = await seedProject({ members: [owner.id, mate.id], cap: 5 });
    const base = `/api/projects/${id}`;
    const status = base + '/requests/status';
    const toggle = (open: boolean) => owner.client.post(status, { open });
    const approve = await prepareApproval(owner, a, id);
    assert.equal((await b.client.post(base + '/join', {})).status, 200);
    assert.equal((await app.client().post(status, { open: false })).status, 401);
    for (const user of [mate, b, unverified]) {
      assert.equal((await user.client.post(status, { open: false })).status, 403);
    }
    assert.equal((await owner.client.post(status, { open: 'false' })).status, 400);
    assert.equal((await app.client().get('/api/state')).json.stats.seats, 3);
    assert.equal((await toggle(false)).status, 200);
    const closed = (await app.client().get('/api/state')).json;
    assert.equal(closed.stats.seats, 0);
    assert.equal(closed.projects[0].requestsOpen, false);
    assert.equal((await b.client.post(base + '/withdraw', {})).status, 200);
    assert.equal((await b.client.post(base + '/join', {})).status, 409);
    assert.equal((await approve()).status, 200);
    for (const phase of ['vote', 'result'] as const) {
      await setPhase(phase);
      assert.equal((await toggle(true)).status, 403);
    }
    await setPhase('build');
    assert.equal((await toggle(true)).status, 200);
    assert.equal((await b.client.post(base + '/join', {})).status, 200);
    assert.equal((await app.client().get('/api/state')).json.stats.seats, 2);
  });

  test('admin can close and reopen independently per team without overriding newer creator changes', async () => {
    const admin = await app.admin();
    const owner = await seedUser(app);
    const applicant = await seedUser(app);
    const other = await seedProject({ members: [(await seedUser(app)).id] });
    const draft = newProject({ memberIds: [owner.id], ownerId: owner.id, requestsOpen: false });
    const created = await admin.post('/api/admin/projects', draft);
    assert.equal(created.status, 201);
    const id = created.json.id;
    const url = '/api/admin/projects/' + id;
    const base = '/api/projects/' + id;
    const read = async () => (await admin.get('/api/admin/overview')).json.teams.find((t: { id: number }) => t.id === id);
    const initial = await read();
    assert.equal(initial.requestsOpen, false);
    assert.equal((await applicant.client.post(base + '/join', {})).status, 409);
    assert.equal((await applicant.client.post(`/api/projects/${other}/join`, {})).status, 200);
    assert.equal((await admin.put(url, { ...draft, version: initial.version, requestsOpen: true })).status, 200);
    const open = await read();
    assert.equal(open.requestsOpen, true);
    assert.equal((await admin.put(url, { ...draft, version: open.version })).status, 200);
    const closed = await read();
    assert.equal(closed.requestsOpen, false);
    assert.equal((await owner.client.post(base + '/requests/status', { open: true })).status, 200);
    assert.equal((await admin.put(url, { ...draft, version: closed.version })).status, 409);
    assert.equal((await applicant.client.post(base + '/join', {})).status, 200);
  });
});
