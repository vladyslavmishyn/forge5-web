// Run on the computer where you will open the Google consent screen.
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';

async function connect() {
  const [, , file, email] = process.argv;
  if (!file || !/^[a-z0-9._+-]+@kenyon\.edu$/i.test(email ?? '')) {
    throw new Error('Expected desktop client file and Kenyon address');
  }
  const { installed } = JSON.parse(await readFile(file, 'utf8'));
  const { client_id, client_secret } = installed;
  if (!client_id?.endsWith('.apps.googleusercontent.com') || !client_secret) throw new Error();
  const scope = 'https://www.googleapis.com/auth/gmail.send';
  const state = randomBytes(32).toString('hex');
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const redirect = 'http://127.0.0.1:' + server.address().port + '/callback';
  const client = new OAuth2Client(client_id, client_secret, redirect);
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  const url = client.generateAuthUrl({
    access_type: 'offline', prompt: 'consent', scope: [scope], state, login_hint: email,
    code_challenge: codeChallenge, code_challenge_method: CodeChallengeMethod.S256,
  });
  const timeout = setTimeout(() => server.close(), 300000);
  try {
    console.log('Open this link in your browser and choose the Kenyon account.\n' + url);
    const code = await new Promise((resolve, reject) => {
      server.once('close', () => reject(new Error()));
      server.on('request', (req, res) => {
        const target = new URL(req.url, redirect);
        res.setHeader('Cache-Control', 'no-store');
        if (target.pathname !== '/callback' || target.searchParams.get('state') !== state) {
          res.writeHead(400).end('Invalid callback');
          return;
        }
        res.end('Return to your terminal to check the result.');
        const code = target.searchParams.get('code');
        if (code) resolve(code);
        else reject(new Error());
      });
    });
    const { tokens } = await client.getToken({ code, codeVerifier });
    if (!tokens.refresh_token || tokens.scope !== scope) throw new Error();
    const content = [
      'GMAIL_CLIENT_ID=' + client_id,
      'GMAIL_CLIENT_SECRET=' + client_secret,
      'GMAIL_REFRESH_TOKEN=' + tokens.refresh_token,
      'MAIL_FROM=Forge5 <' + email + '>',
    ].join('\n');
    await writeFile('.env.gmail', content + '\n', { mode: 0o600, flag: 'wx' });
    console.log('Created private .env.gmail for Render. Keep this file out of chat and Git.');
  } finally {
    clearTimeout(timeout);
    server.close();
    server.closeAllConnections();
  }
}

connect().catch(() => {
  console.error('Setup failed. Check the Desktop client JSON, Kenyon address, consent, and whether .env.gmail already exists.');
  process.exitCode = 1;
});
