import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { sendReminders } from '../src/reminders.js';
import type { Mail } from '../src/mailer.js';
import { APP_URL, endPool, pool, resetDb, seedUser, startApp } from './helpers.js';

beforeEach(resetDb);
after(endPool);

test('only verified users get reminders within 24 hours, including concurrent workers and restarts', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  const user = await seedUser(app);
  await seedUser(app, { verified: false });
  const messages: Mail[] = [];
  const run = (at: string) => sendReminders(pool(), {
    async send(mail) { messages.push(mail); },
  }, APP_URL, new Date(at));
  await run('2027-02-19T13:59Z');
  assert.equal(messages.length, 0);
  await Promise.all([run('2027-02-19T14:00Z'), run('2027-02-19T14:00Z')]);
  await endPool();
  await run('2027-02-20T13:00Z');
  await seedUser(app);
  await run('2027-02-20T14:00Z');
  assert.deepEqual(messages.map((m) => m.to), [user.email]);
  assert.match(messages[0]!.text, /February 20, 2027/);
});

test('a failed delivery retries after the lease expires', async (t) => {
  const app = await startApp();
  t.after(() => app.close());
  await seedUser(app);
  let attempts = 0;
  const send = async () => {
    if (++attempts === 1) throw new Error('SMTP unavailable');
  };
  for (const minute of ['00', '09', '10', '30']) {
    await sendReminders(pool(), { send }, APP_URL, new Date('2027-02-19T14:' + minute + 'Z'));
    assert.equal(attempts, minute < '10' ? 1 : 2);
  }
});
