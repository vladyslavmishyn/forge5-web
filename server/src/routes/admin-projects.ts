import { Router } from 'express';
import { z } from 'zod';
import { TEAM_CAP_MAX } from '../../../shared/constants.js';
import type { Deps } from '../app.js';
import { withTx } from '../db.js';
import { bad, conflict, idParam, notFound, parse } from '../http.js';
import { checkDeparture } from '../membership.js';
import { getPhase, requirePhase } from '../sessions.js';
import { projectSchema, PROJECT_MSG } from './team.js';

const memberId = z.number().int().positive();
const roster = projectSchema.extend({
  memberIds: z.array(memberId).max(TEAM_CAP_MAX),
  ownerId: memberId.nullable(),
  requestsOpen: z.boolean().optional(),
});
const update = roster.extend({ version: z.string().min(1).max(256) });

// Project edits change xmin. Joins and departures change the ordered roster.
export const teamSnapshot = `
  SELECT p.id, p.title, p.blurb, p.fields, p.cap, p.need, p.requests_open AS "requestsOpen", p.created_by AS "ownerId",
         array_to_json(m.ids) AS "memberIds", p.xmin::text || ':' || m.ids::text AS version
    FROM projects p
    CROSS JOIN LATERAL (
      SELECT ARRAY(SELECT id FROM users WHERE project_id = p.id ORDER BY id) AS ids
    ) m`;

// Mounted behind the organizer session check.
export function adminProjects({ pool, stateCache }: Deps) {
  const router = Router();

  async function save(body: z.infer<typeof roster>, existing?: { id: number; version: string }) {
    const { memberIds, ownerId, title, blurb, fields, cap, need } = body;
    if (new Set(memberIds).size !== memberIds.length || memberIds.length > cap) {
      throw bad('Choose distinct participants within the team size cap.');
    }
    if (ownerId === null ? memberIds.length > 0 : !memberIds.includes(ownerId)) {
      throw bad('Choose a project creator from the team.');
    }
    const id = await withTx(pool, async c => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], 'Teams are locked.');
      let projectId: number;
      const values = [title, blurb, fields, cap, need ?? ''];
      if (existing) {
        projectId = existing.id;
        const lock = await c.query('SELECT id FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
        if (!lock.rowCount) throw notFound('Project no longer exists.');
        const snapshot = await c.query(teamSnapshot + ' WHERE p.id = $1', [projectId]);
        if (snapshot.rows[0].version !== existing.version) {
          throw conflict('This team changed. Reopen the editor to load the latest version.');
        }
      } else {
        const created = await c.query(
          'INSERT INTO projects (title, blurb, fields, cap, need) VALUES ($1,$2,$3,$4,$5) RETURNING id', values,
        );
        projectId = created.rows[0].id;
      }

      const people = await c.query(
        `SELECT id FROM users WHERE id = ANY($1::bigint[]) AND email_verified_at IS NOT NULL
           AND (project_id IS NULL OR project_id = $2) ORDER BY id FOR UPDATE`, [memberIds, projectId],
      );
      if (people.rowCount !== memberIds.length) {
        throw conflict('Every member must be verified and available. Move participants from other teams in Registrations.');
      }
      await c.query(
        `UPDATE projects SET title=$1, blurb=$2, fields=$3, cap=$4, need=$5, created_by=$6,
           requests_open=COALESCE($8, requests_open) WHERE id=$7`,
        [...values, ownerId, projectId, body.requestsOpen],
      );
      const removed = await c.query(
        `UPDATE users SET project_id = NULL, team_joined_at = NULL
          WHERE project_id = $1 AND NOT (id = ANY($2::bigint[]))`, [projectId, memberIds],
      );
      await c.query(
        `UPDATE users SET project_id = $1, team_joined_at = now()
          WHERE id = ANY($2::bigint[]) AND project_id IS NULL`, [projectId, memberIds],
      );
      await c.query('DELETE FROM join_requests WHERE applicant_id = ANY($1::bigint[])', [memberIds]);
      // Ownership has already been reassigned. Check equipment against the final roster.
      if (removed.rowCount) await checkDeparture(c, projectId, false);
      return projectId;
    });
    stateCache.invalidate();
    return { id };
  }

  router.post('/', async (req, res) => {
    res.status(201).json(await save(parse(roster, req.body, PROJECT_MSG)));
  });
  router.put('/:id', async (req, res) => {
    const body = parse(update, req.body, PROJECT_MSG);
    res.json(await save(body, { id: idParam(req.params.id), version: body.version }));
  });
  return router;
}
