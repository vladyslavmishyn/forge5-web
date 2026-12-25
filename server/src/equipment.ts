import type { Pool, PoolClient } from './db.js';

export async function teamEquipment(db: Pool | PoolClient, projectId: number) {
  const { rows } = await db.query<{ key: string; name: string; qty: number }>(
    `SELECT e.key, e.name, sum(i.qty)::int AS qty
       FROM equipment_requests r
       JOIN equipment_request_items i ON i.request_id = r.id
       JOIN equipment e ON e.key = i.equipment_key
      WHERE r.project_id = $1 AND r.returned_at IS NULL
      GROUP BY e.key ORDER BY e.sort`,
    [projectId],
  );
  return rows;
}
