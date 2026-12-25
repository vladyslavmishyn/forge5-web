import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gmailMailer, trackMail } from '../src/mailer.js';
import { loadConfig } from '../src/config.js';
import { endPool, pool, resetDb, startApp, seedUser, seedProject, TEST_DB } from './helpers.js';

test('admin overview shows teams and Gmail outcomes without secrets', async (t) => {
  await resetDb();
  await pool().query('TRUNCATE mail_history');
  const app = await startApp();
  t.after(async () => { await app.close(); await endPool(); });
  const user = await seedUser(app);
  const team = await seedProject({ members: [user.id] });
  const path = '/api/admin/overview';
  assert.equal((await app.client().get(path)).status, 401);
  assert.equal((await user.client.get(path)).status, 401);
  const send = trackMail(pool(), gmailMailer('Forge5 <test@example.org>', async () => 'mock-token'), 'Gmail');
  const mail = { to: user.email, kind: 'confirm' as const, subject: 'Forge5', text: 'private-link', link: 'private-link' };
  let status = 200;
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
      assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer mock-token');
      const raw = Buffer.from(JSON.parse(String(options?.body)).raw, 'base64url').toString();
      assert.ok(raw.includes('To: ' + user.email));
      assert.ok(raw.includes(mail.text));
      return new Response('{}', { status });
    };
    await send.send(mail);
    status = 403;
    await assert.rejects(send.send(mail), /Gmail rejected/);
  } finally {
    globalThis.fetch = realFetch;
  }
  const result = await (await app.admin()).get(path);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(result.json.people[0].teamId, team);
  assert.equal(result.json.teams[0].id, team);
  assert.deepEqual(result.json.mail.map((m: { status: string }) => m.status), ['Failed', 'Accepted']);
  assert.doesNotMatch(result.text, /private-link|mock-token|token_hash|diet/);
});

test('Gmail configuration requires one complete mail channel', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: TEST_DB, APP_URL: 'https://example.org',
    GMAIL_CLIENT_ID: 'client', GMAIL_CLIENT_SECRET: 'secret', GMAIL_REFRESH_TOKEN: 'refresh', MAIL_FROM: 'Forge5 <test@example.org>' };
  assert.ok(loadConfig(env).gmail);
  assert.throws(() => loadConfig({ ...env, GMAIL_REFRESH_TOKEN: '' }), /GMAIL_REFRESH_TOKEN/);
  assert.throws(() => loadConfig({ ...env, SMTP_URL: 'smtp://localhost' }), /SMTP_URL/);
});
