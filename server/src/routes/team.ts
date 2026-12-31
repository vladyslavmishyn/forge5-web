import { checkDeparture } from '../membership.js';
import { teamEquipment } from '../equipment.js';
import { Router } from 'express';
import { z } from 'zod';
import { FIELD_KEYS, MAX_VOTES, TEAM_EQUIPMENT_LIMIT, TEAM_CAP_MAX, TEAM_CAP_MIN, projectCode } from '../../../shared/constants.js';
import { withTx } from '../db.js';
import { bad, conflict, forbidden, idParam, notFound, paragraph, parse, text } from '../http.js';
import { getPhase, requirePhase } from '../sessions.js';
import type { Deps } from '../app.js';

const TEAMS_LOCKED = 'Teams are locked once voting starts.';

export const projectSchema = z
  .object({
    title: text(1, 80),
    blurb: paragraph(1, 280),
    fields: z
      .array(z.string().refine((k) => FIELD_KEYS.includes(k)))
      .max(FIELD_KEYS.length)
      .refine((a) => new Set(a).size === a.length && a.length >= 2),
    cap: z.number().int().min(TEAM_CAP_MIN).max(TEAM_CAP_MAX),
    need: z.union([text(0, 120), z.null()]).optional(),
  })
  .strict();

export const PROJECT_MSG: Record<string, string> = {
  title: 'A title is required (up to 80 characters).',
  blurb: 'A one-line pitch is required (up to 280 characters).',
  fields: 'Pick at least two fields — Forge5 projects are interdisciplinary by rule.',
  cap: 'Team size cap must be between 2 and 5.',
  need: '“Looking for” must be at most 120 characters.',
};

const equipmentSchema = z
  .object({
    items: z
      .record(z.string().regex(/^[a-z0-9_-]{1,32}$/), z.number().int().min(1).max(999))
      .refine((o) => Object.keys(o).length >= 1 && Object.keys(o).length <= 50),
  })
  .strict();

const ballotSchema = z
  .object({
    projectIds: z
      .array(
        z.union([
          z.number().int().positive(),
          z
            .string()
            .regex(/^(P-?)?\d{1,9}$/i)
            .transform((s) => Number(s.replace(/^P-?/i, ''))),
        ]),
      )
      .min(1)
      .max(MAX_VOTES),
  })
  .strict();

export function teamRoutes({ pool, sessions, limiters, stateCache }: Deps): Router {
  const r = Router();

  // Use the verified account as the write budget, independent of campus NAT.
  r.use(['/projects', '/equipment/requests', '/ballot'], async (req, res, next) => {
    if (req.method !== 'POST') return next();
    await sessions.requireUser(req, res);
    return limiters.teamWrite(req, res, next);
  });

  // ------------------------------------------------------------- projects
  r.post('/projects', async (req, res) => {
    const user = await sessions.requireUser(req, res);
    const body = parse(projectSchema, req.body, PROJECT_MSG);
    const id = await withTx(pool, async (c) => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], TEAMS_LOCKED);
      const p = await c.query<{ id: number }>(
        `INSERT INTO projects (title, blurb, fields, cap, need, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [body.title, body.blurb, body.fields, body.cap, body.need?.trim() ?? '', user.id],
      );
      const pid = p.rows[0]!.id;
      const u = await c.query(
        'UPDATE users SET project_id = $1, team_joined_at = now() WHERE id = $2 AND project_id IS NULL',
        [pid, user.id],
      );
      if (u.rowCount !== 1) throw conflict('You are already on a team.');
      await c.query('DELETE FROM join_requests WHERE applicant_id = $1', [user.id]);
      return pid;
    });
    stateCache.invalidate();
    res.status(201).json({ id, code: projectCode(id) });
  });

  r.post('/projects/:id/requests/status', async (req, res) => {
    const user = await sessions.requireUser(req, res);
    const id = idParam(req.params.id);
    const { open } = parse(z.object({ open: z.boolean() }).strict(), req.body);
    await withTx(pool, async c => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], TEAMS_LOCKED);
      const changed = await c.query(
        `UPDATE projects p SET requests_open = $1
          WHERE p.id = $2 AND p.created_by = $3
            AND EXISTS (SELECT 1 FROM users WHERE id = $3 AND project_id = p.id AND email_verified_at IS NOT NULL)`,
        [open, id, user.id],
      );
      if (!changed.rowCount) throw forbidden('Only the project creator can change join requests.');
    });
    stateCache.invalidate();
    res.json({ open });
  });

  // Lock the project before counting seats, then the applicant before changing
  // membership or clearing competing requests across projects.
  for (const action of ['join', 'withdraw', 'approve', 'reject'] as const) {
    const decision = action === 'approve' || action === 'reject';
    const path = decision ? '/projects/:id/requests/:requestId/' : '/projects/:id/';
    r.post(path + action, async (req, res) => {
      const user = await sessions.requireUser(req, res);
      const id = idParam(req.params.id);
      parse(z.object({}).strict(), req.body);
      const requestId = await withTx(pool, async (c) => {
        requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], TEAMS_LOCKED);
        const project = (await c.query<{ cap: number; requests_open: boolean; created_by: number | null }>(
          'SELECT cap, requests_open, created_by FROM projects WHERE id = $1 FOR UPDATE', [id],
        )).rows[0];
        if (!project) throw notFound('No such project.');
        if (action === 'join' && !project.requests_open) throw conflict('This team has closed join requests.');
        if (action === 'withdraw') {
          const removed = await c.query(
            'DELETE FROM join_requests WHERE project_id = $1 AND applicant_id = $2', [id, user.id],
          );
          if (!removed.rowCount) throw notFound('No pending request.');
          return;
        }

        // Older projects may have lost their creator before requests were introduced.
        const reviewer = await c.query(
          'SELECT 1 FROM users WHERE id = $1 AND project_id = $2 AND email_verified_at IS NOT NULL',
          [project.created_by, id],
        );
        if (!reviewer.rowCount) throw conflict('This project has no active creator to review requests.');

        let applicant = user.id;
        if (decision) {
          if (project.created_by !== user.id || user.project_id !== id) {
            throw forbidden('Only the project creator can review applications.');
          }
          const rid = idParam(req.params.requestId);
          const pending = await c.query<{ applicant_id: number }>(
            'SELECT applicant_id FROM join_requests WHERE project_id = $1 AND id = $2', [id, rid],
          );
          if (!pending.rows[0]) throw conflict('This request is no longer pending.');
          applicant = pending.rows[0].applicant_id;
          if (action === 'reject') {
            const removed = await c.query('DELETE FROM join_requests WHERE id = $1', [rid]);
            if (!removed.rowCount) throw conflict('This request is no longer pending.');
            return;
          }
        }

        const eligible = await c.query(
          'SELECT id FROM users WHERE id = $1 AND project_id IS NULL AND email_verified_at IS NOT NULL FOR UPDATE',
          [applicant],
        );
        if (!eligible.rowCount) throw conflict('A verified participant without a team is required.');
        const n = await c.query('SELECT count(*) AS n FROM users WHERE project_id = $1', [id]);
        if (n.rows[0].n >= project.cap) throw conflict('That team just filled up.');
        if (action === 'join') {
          const added = await c.query<{ id: number }>(
            'INSERT INTO join_requests (project_id, applicant_id) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING id',
            [id, applicant],
          );
          if (!added.rows[0]) throw conflict('You already requested to join this project.');
          return added.rows[0].id;
        }

        const cleared = await c.query<{ project_id: number }>(
          'DELETE FROM join_requests WHERE applicant_id = $1 RETURNING project_id', [applicant],
        );
        if (!cleared.rows.some(row => row.project_id === id)) throw conflict('This request is no longer pending.');
        await c.query('UPDATE users SET project_id = $1, team_joined_at = now() WHERE id = $2', [id, applicant]);
      });
      if (action === 'approve') stateCache.invalidate();
      res.json({ ok: true, requestId });
    });
  }

  r.post('/projects/:id/leave', async (req, res) => {
    const user = await sessions.requireUser(req, res);
    const id = idParam(req.params.id);
    parse(z.object({}).strict(), req.body);
    const result = await withTx(pool, async (c) => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], TEAMS_LOCKED);
      const p = await c.query<{ title: string; created_by: number | null }>('SELECT title, created_by FROM projects WHERE id = $1 FOR UPDATE', [id]);
      if (!p.rows[0]) throw notFound('No such project.');
      const u = await c.query(
        'UPDATE users SET project_id = NULL, team_joined_at = NULL WHERE id = $1 AND project_id = $2',
        [user.id, id],
      );
      if (u.rowCount !== 1) throw forbidden('You are not on this team.');
      await checkDeparture(c, id, p.rows[0].created_by === user.id);
      // Delete the project if nobody is left and nothing is checked out (or voted for).
      const del = await c.query(
        `DELETE FROM projects p
          WHERE p.id = $1
            AND NOT EXISTS (SELECT 1 FROM users WHERE project_id = p.id)
            AND NOT EXISTS (SELECT 1 FROM equipment_requests WHERE project_id = p.id AND returned_at IS NULL)
            AND NOT EXISTS (SELECT 1 FROM ballot_votes WHERE project_id = p.id)`,
        [id],
      );
      return { title: p.rows[0].title, deleted: del.rowCount === 1 };
    });
    stateCache.invalidate();
    res.json({ ok: true, ...result });
  });

  // ------------------------------------------------------------ equipment
  r.post('/equipment/requests', async (req, res) => {
    const user = await sessions.requireUser(req, res);
    const { items } = parse(equipmentSchema, req.body, {
      items: 'Quantities must be whole numbers from 1 to 999 for known items.',
    });
    const keys = Object.keys(items).sort();
    const out = await withTx(pool, async (c) => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], 'The equipment desk is closed for new requests.');
      // Join and leave also lock this project before changing membership.
      const projectId = user.project_id;
      if (!projectId) throw forbidden('Join or post a project first — the desk issues one pick-list per team.');
      await c.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      const team = await c.query<{ id: number }>(
        'SELECT id FROM users WHERE project_id = $1 AND email_verified_at IS NOT NULL',
        [projectId],
      );
      if (!team.rows.some((member) => member.id === user.id)) throw forbidden('You are no longer on this team.');
      if (team.rows.length < TEAM_CAP_MIN) throw forbidden('Equipment requires at least two confirmed team members.');
      // The project lock serializes requests even when teammates order different items.
      const held = await teamEquipment(c, projectId);
      const remaining = Math.max(0, TEAM_EQUIPMENT_LIMIT - held.reduce((sum, item) => sum + item.qty, 0));
      const total = keys.reduce((s, k) => s + items[k]!, 0);
      if (total > remaining) {
        throw conflict(`Teams can hold up to ${TEAM_EQUIPMENT_LIMIT} pieces at once. Your team can request ${remaining} more.`);
      }
      const eq = await c.query<{ key: string; name: string; stock_total: number }>(
        'SELECT key, name, stock_total FROM equipment WHERE key = ANY($1::text[]) ORDER BY key FOR UPDATE',
        [keys],
      );
      if (eq.rows.length !== keys.length) throw bad('Unknown equipment item.');
      const used = await c.query<{ key: string; used: number }>(
        `SELECT i.equipment_key AS key, sum(i.qty)::int AS used
           FROM equipment_request_items i
           JOIN equipment_requests r ON r.id = i.request_id
          WHERE r.returned_at IS NULL AND i.equipment_key = ANY($1::text[])
          GROUP BY i.equipment_key`,
        [keys],
      );
      const usedBy = new Map(used.rows.map((u) => [u.key, u.used]));
      for (const e of eq.rows) {
        const available = Math.max(0, e.stock_total - (usedBy.get(e.key) ?? 0));
        if (items[e.key]! > available) {
          throw conflict(
            available === 0 ? `No more ${e.name} in stock.` : `Only ${available} × ${e.name} left in stock.`,
          );
        }
      }
      const rq = await c.query<{ id: number }>(
        'INSERT INTO equipment_requests (project_id, requested_by) VALUES ($1, $2) RETURNING id',
        [projectId, user.id],
      );
      const rid = rq.rows[0]!.id;
      await c.query(
        `INSERT INTO equipment_request_items (request_id, equipment_key, qty)
         SELECT $1, k, q FROM unnest($2::text[], $3::int[]) AS t(k, q)`,
        [rid, keys, keys.map((k) => items[k]!)],
      );
      return { id: rid, total };
    });
    stateCache.invalidate();
    res.status(201).json({ ok: true, ...out });
  });

  // ---------------------------------------------------------------- ballot
  r.post('/ballot', async (req, res) => {
    const user = await sessions.requireUser(req, res);
    const { projectIds } = parse(ballotSchema, req.body, {
      projectIds: 'Pick between one and three projects.',
    });
    const ids = [...new Set(projectIds)];
    if (ids.length !== projectIds.length) throw bad('Each project can get only one of your votes.');
    await withTx(pool, async (c) => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['vote'], 'Voting is not open.');
      const me = await c.query<{ project_id: number | null }>(
        'SELECT project_id FROM users WHERE id = $1 FOR SHARE',
        [user.id],
      );
      const row = me.rows[0]!;
      if (row.project_id !== null && ids.includes(row.project_id)) {
        throw forbidden('You cannot vote for your own team.');
      }
      const found = await c.query<{ n: number }>('SELECT count(*) AS n FROM projects WHERE id = ANY($1::bigint[])', [
        ids,
      ]);
      if (found.rows[0]!.n !== ids.length) throw notFound('One of those projects no longer exists.');
      const eligible = await c.query(
        `SELECT project_id FROM users WHERE project_id = ANY($1::bigint[]) AND email_verified_at IS NOT NULL
          GROUP BY project_id HAVING count(*) >= $2`,
        [ids, TEAM_CAP_MIN],
      );
      if (eligible.rowCount !== ids.length) throw forbidden('Only teams with at least two confirmed members are eligible.');
      const b = await c.query('INSERT INTO ballots (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [user.id]);
      if (b.rowCount !== 1) throw conflict('You already voted.');
      await c.query(
        'INSERT INTO ballot_votes (user_id, project_id) SELECT $1, unnest($2::bigint[])',
        [user.id, ids],
      );
    });
    res.status(201).json({ ok: true, votes: ids });
  });

  return r;
}
