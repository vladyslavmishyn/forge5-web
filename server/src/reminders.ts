import type { Pool } from './db.js';
import type { Mailer } from './mailer.js';
import { normalizeEmail } from '../../shared/constants.js';

const event = new Date('2027-02-20T09:00:00-05:00');
const eventDate = event.toLocaleDateString('en-US', { timeZone: 'America/New_York', dateStyle: 'long' });
const startTime = event.toLocaleTimeString('en-US', { timeZone: 'America/New_York', timeStyle: 'short' });
const day = 24 * 60 * 60 * 1000;

// Each claim is committed before contacting SMTP. A crashed worker leaves a
// ten-minute lease. SMTP acceptance and database commit cannot be atomic.
export async function sendReminders(pool: Pool, mailer: Mailer, appUrl: string, now = new Date()) {
  const remaining = event.getTime() - now.getTime();
  if (remaining <= 0 || remaining > day) return;
  const claimed = await pool.query<{ id: number; email: string }>(
    `WITH recipients AS (
       SELECT u.id, u.email FROM users u
       LEFT JOIN event_reminders r ON r.user_id = u.id AND r.event_at = $1
       WHERE u.email_verified_at IS NOT NULL AND r.sent_at IS NULL
         AND (r.retry_at IS NULL OR r.retry_at <= $2)
       ORDER BY r.retry_at NULLS FIRST, u.id LIMIT 20
     ), claimed AS (
       INSERT INTO event_reminders (user_id, event_at, retry_at)
       SELECT id, $1, $2::timestamptz + interval '10 minutes' FROM recipients
       ON CONFLICT (event_at, user_id) DO UPDATE SET retry_at = excluded.retry_at
         WHERE event_reminders.sent_at IS NULL AND event_reminders.retry_at <= $2
       RETURNING user_id
     ) SELECT id, email FROM recipients JOIN claimed ON id = user_id`,
    [event, now],
  );
  for (const { id, email } of claimed.rows) {
    if (normalizeEmail(email) !== email) continue;
    try {
      await mailer.send({
        kind: 'reminder', to: email, link: appUrl,
        subject: `Forge5 reminder — ${eventDate}`,
        text: `Forge5 starts ${eventDate} at ${startTime} Eastern and ends at 6:00 p.m. Eastern.\n\nCheck your team and schedule at ${appUrl}\n`,
      });
      await pool.query('UPDATE event_reminders SET sent_at = now() WHERE user_id = $1 AND event_at = $2', [id, event]);
    } catch {
      console.error('[reminders] Delivery or receipt update failed. Will retry.');
    }
  }
}

export function startReminders(pool: Pool, mailer: Mailer, appUrl: string) {
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      await sendReminders(pool, mailer, appUrl);
    } catch {
      console.error('[reminders] Unable to check pending reminders.');
    } finally {
      running = false;
    }
  }
  void tick();
  const timer = setInterval(tick, 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
