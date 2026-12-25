import { OAuth2Client } from 'google-auth-library';
import nodemailer from 'nodemailer';
import type { Config } from './config.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  /** What the mail is for — lets tests and logs distinguish mails without parsing text. */
  kind: 'signin' | 'confirm' | 'reminder' | 'test';
  /** The portal or sign-in link contained in the text. */
  link: string;
}

export interface Mailer {
  send(mail: Mail): Promise<void>;
}

export function gmailMailer(from: string, accessToken: () => Promise<string>): Mailer {
  const mime = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  return {
    async send(mail) {
      const message = await mime.sendMail({
        from, to: { name: '', address: mail.to }, subject: mail.subject, text: mail.text, html: mail.html,
      });
      const result = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: message.message.toString('base64url') }),
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      await result.body?.cancel();
      if (!result.ok) throw new Error('Gmail rejected the message');
    },
  };
}

export function createMailer(config: Pick<Config, 'gmail' | 'smtpUrl' | 'mailFrom' | 'isProduction'>): Mailer {
  if (config.gmail) {
    const client = new OAuth2Client(config.gmail.clientId, config.gmail.clientSecret);
    client.setCredentials({ refresh_token: config.gmail.refreshToken });
    return gmailMailer(config.mailFrom, async () => {
      const { token } = await client.getAccessToken();
      if (!token) throw new Error('Gmail authorization failed');
      return token;
    });
  }
  if (config.smtpUrl) {
    const url = new URL(config.smtpUrl);
    if (config.isProduction) {
      url.searchParams.set('requireTLS', 'true');
      url.searchParams.set('ignoreTLS', 'false');
    }
    const transport = nodemailer.createTransport(url.href);
    return {
      async send(mail) {
        await transport.sendMail({ from: config.mailFrom, to: { name: '', address: mail.to }, subject: mail.subject, text: mail.text, html: mail.html });
      },
    };
  }
  if (config.isProduction) throw new Error('Production requires SMTP.');
  return {
    async send(mail) {
      console.log(
        `\n[mail:dev] ---------------------------------------------\n` +
          `To: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n` +
          `[mail:dev] ---------------------------------------------\n`,
      );
    },
  };
}

// Record only the envelope and outcome. Never store sign-in links or provider errors.
export function trackMail(pool: import('./db.js').Pool, mailer: Mailer, transport: 'SMTP' | 'Gmail' | 'Preview'): Mailer {
  return {
    async send(mail) {
      const result = await pool.query(
        "INSERT INTO mail_history (recipient, kind, transport, status) VALUES ($1,$2,$3,'Sending') RETURNING id",
        [mail.to, mail.kind, transport],
      );
      const update = async (status: string) => {
        try {
          await pool.query('UPDATE mail_history SET status=$1 WHERE id=$2', [status, result.rows[0].id]);
        } catch {
          console.error('[mail] History update failed');
        }
      };
      try {
        await mailer.send(mail);
      } catch (error) {
        await update('Failed');
        throw error;
      }
      await update(transport === 'Preview' ? 'Preview' : 'Accepted');
    },
  };
}
