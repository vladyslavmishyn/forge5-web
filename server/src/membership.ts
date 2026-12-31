import { TEAM_CAP_MIN } from '../../shared/constants.js';
import type { PoolClient } from './db.js';
import { conflict, notFound } from './http.js';

// Run after removing the member, while holding the project lock.
export async function checkDeparture(c: PoolClient, projectId: number, creatorLeaving: boolean) {
  if (creatorLeaving &&
      (await c.query('SELECT 1 FROM users WHERE project_id = $1 LIMIT 1', [projectId])).rowCount) {
    throw conflict('The creator must stay until all other members leave.');
  }
  const outstanding = await c.query(
    `SELECT 1 FROM equipment_requests WHERE project_id = $1 AND returned_at IS NULL
       AND (SELECT count(*) FROM users WHERE project_id = $1 AND email_verified_at IS NOT NULL) < $2
     LIMIT 1`,
    [projectId, TEAM_CAP_MIN],
  );
  if (outstanding.rowCount) throw conflict('Return equipment before leaving fewer than two confirmed members.');
}

export async function assignTeam(c: PoolClient, userId: number, from: number | null, to: number | null) {
  // Consistent order for simultaneous transfers. As in approvals, lock projects before users.
  const ids = [from, to].filter(id => id !== null);
  const { rows } = await c.query<{ id: number; cap: number; created_by: number | null }>(
    'SELECT id, cap, created_by FROM projects WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE', [ids],
  );
  const current = await c.query(
    'SELECT project_id, email_verified_at FROM users WHERE id = $1 FOR UPDATE', [userId],
  );
  const user = current.rows[0];
  if (!user) throw notFound('Participant not found.');
  if (user.project_id !== from) throw conflict('Team changed. Reopen the participant and try again.');
  if (from === to) return;
  if (to !== null) {
    if (!user.email_verified_at) throw conflict('Only verified participants can be assigned to teams.');
    const target = rows.find(p => p.id === to);
    if (!target) throw notFound('Team not found.');
    const members = await c.query('SELECT count(*) AS n FROM users WHERE project_id = $1', [to]);
    if (members.rows[0].n >= target.cap) throw conflict('That team is full.');
    if (members.rows[0].n === 0) {
      await c.query('UPDATE projects SET created_by = $1 WHERE id = $2', [userId, to]);
    }
    await c.query('DELETE FROM join_requests WHERE applicant_id = $1', [userId]);
  }
  await c.query(
    'UPDATE users SET project_id = $2, team_joined_at = CASE WHEN $2::bigint IS NOT NULL THEN now() END WHERE id = $1',
    [userId, to],
  );
  if (from !== null) {
    const creatorLeaving = rows.find(p => p.id === from)?.created_by === userId;
    await checkDeparture(c, from, creatorLeaving);
    // Keep empty projects available for reassignment by the organizer.
    if (creatorLeaving) await c.query('UPDATE projects SET created_by = NULL WHERE id = $1', [from]);
  }
}
