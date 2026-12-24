import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createMailer } from '../src/mailer.js';
import { sendReminders } from '../src/reminders.js';
import { APP_URL, Client, endPool, pool, resetDb, TEST_DB, validRegistration } from './helpers.js';

test('production requires HTTPS and a configured mail service', () => {
  const env = { NODE_ENV: 'production', DATABASE_URL: TEST_DB, APP_URL: 'https://example.org' };
  assert.throws(() => loadConfig(env), /SMTP_URL/);
  assert.throws(() => loadConfig({ ...env, APP_URL }), /HTTPS/);
  assert.throws(() => loadConfig({ ...env, SMTP_URL: 'file:///tmp/mail', MAIL_FROM: 'test@example.org' }), /SMTP_URL/);
});

test('registration, passwordless recovery and reminder reach a loopback SMTP inbox', { timeout: 15000 }, async (t) => {
  await resetDb();
  const body = validRegistration({ email: 'participant+test@example.org', college: 'Other institution' });
  const inbox: string[] = [];
  const smtp = createServer((socket) => {
    socket.write('220 localhost ESMTP\r\n');
    let data: string[] | undefined;
    createInterface({ input: socket }).on('line', (line) => {
      if (data) {
        if (line !== '.') return void data.push(line);
        inbox.push(data.join('\n').replace(/=\n/g, '').replace(/=3D/g, '='));
        data = undefined;
        socket.write('250 accepted\r\n');
        smtp.emit('delivered');
      } else if (line === 'DATA') {
        data = [];
        socket.write('354 send message\r\n');
      } else if (line === 'QUIT') socket.end('221 bye\r\n');
      else socket.write('250 localhost\r\n');
    });
  });
  smtp.listen(0, '127.0.0.1');
  await once(smtp, 'listening');
  const config = loadConfig({
    DATABASE_URL: TEST_DB, APP_URL, MAIL_FROM: 'forge@example.org',
    SMTP_URL: 'smtp://127.0.0.1:' + (smtp.address() as AddressInfo).port,
  });
  const mailer = createMailer(config);
  const server = createApp({ pool: pool(), config, mailer }).listen(0, '127.0.0.1');
  t.after(async () => {
    server.closeAllConnections();
    server.close();
    smtp.close();
    await endPool();
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const first = new Client(base);
  for (const registration of [true, false]) {
    const delivered = once(smtp, 'delivered', { signal: AbortSignal.timeout(4000) });
    const response = registration
      ? await first.post('/api/register', body)
      : await first.post('/api/auth/link', { email: body.email });
    assert.equal(response.status, registration ? 201 : 200);
    await delivered;
    const message = inbox.at(-1)!;
    assert.ok(message.includes('To: ' + body.email));
    const token = message.match(/\/signin#token=([\w-]{43})/)?.[1];
    assert.ok(token);
    const client = registration ? first : new Client(base);
    const me = await client.post('/api/auth/redeem', { token });
    assert.equal(me.json.user.emailVerified, true);
    if (!registration) {
      assert.equal((await first.get('/api/me')).json.user, null);
      const project = await client.post('/api/projects', {
        title: 'Test', blurb: 'Test project', fields: ['cs', 'art'], cap: 3,
      });
      assert.equal(project.status, 201);
    }
  }
  await sendReminders(pool(), mailer, APP_URL, new Date('2027-02-19T15:00Z'));
  assert.equal(inbox.length, 3);
  assert.match(inbox[2]!, /February 20, 2027/);
});
