import { assignTeam } from '../membership.js';
import { confirmationContent } from '../confirmation.js';
import { Router } from 'express';
import { z } from 'zod';
import { normalizeEmail, INSTITUTIONS, SKILLS } from '../../../shared/constants.js';
import { withTx } from '../db.js';
import { bad, conflict, idParam, notFound, hashToken, newToken, parse, text } from '../http.js';
import type { Mail } from '../mailer.js';
import { getPhase, requirePhase } from '../sessions.js';
import type { Deps } from '../app.js';
import { meBody } from './public.js';

const SIGNIN_TTL_S = 20 * 60;
const CONFIRM_TTL_S = 48 * 3600;

const emailSchema = z.string().max(254).transform(normalizeEmail).pipe(z.string());

const registerSchema = z
  .object({
    name: text(1, 80),
    email: emailSchema,
    college: z.string().refine((s) => INSTITUTIONS.includes(s)),
    major: z.union([text(0, 80), z.null()]).optional(),
    skills: z
      .array(z.string().refine((s) => SKILLS.includes(s)))
      .max(SKILLS.length)
      .refine((a) => new Set(a).size === a.length)
      .default([]),
    diet: z.union([text(0, 120), z.null()]).optional(),
    aiPolicy: z.literal(true),
    waiver: z.literal(true),
  })
  .strict();

const REGISTER_MSG: Record<string, string> = {
  name: 'Enter your full name (up to 80 characters, no special control characters).',
  email: 'Enter a valid email address.',
  college: 'Pick your institution from the list.',
  major: 'Major / field must be at most 80 characters.',
  skills: 'Pick skills from the list only.',
  diet: 'Dietary needs must be at most 120 characters.',
  aiPolicy: 'You need to accept the AI credit policy and the waiver.',
  waiver: 'You need to accept the AI credit policy and the waiver.',
};

export function authRoutes({ pool, sessions, config, mailer, limiters, stateCache }: Deps): Router {
  const r = Router();

  const link = (token: string) => `${config.appUrl}/signin#token=${token}`;

  async function issueToken(
    db: Pick<typeof pool, 'query'>,
    userId: number,
    purpose: 'signin' | 'confirm',
  ): Promise<string> {
    const token = newToken();
    await db.query(
      `INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(secs => $4))`,
      [hashToken(token), userId, purpose, purpose === 'signin' ? SIGNIN_TTL_S : CONFIRM_TTL_S],
    );
    return token;
  }

  function send(mail: Mail) {
    // Fire-and-forget: a mail outage must not fail the request. Never log the address or link.
    mailer.send(mail).catch((err: unknown) => {
      console.error('[mail] send failed:', (err as { code?: string }).code ?? (err as Error)?.name ?? 'error');
    });
  }

  async function insertParticipant(c: Pick<typeof pool, 'query'>, body: z.infer<typeof registerSchema>, verified: boolean) {
    const major = body.major?.trim() || 'Undeclared';
    const diet = body.diet?.trim() ?? '';

    const phase = await getPhase(c, 'FOR SHARE');
    requirePhase(phase, ['reg', 'build'], 'Registration is closed.');
    const ins = await c.query<{ id: number }>(
      `INSERT INTO users (name, email, college, major, skills, diet, accepted_ai_policy, accepted_waiver, email_verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, true, true, CASE WHEN $7 THEN now() END)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [body.name, body.email, body.college, major, body.skills, diet, verified],
    );
    const id = ins.rows[0]?.id;
    if (!id) throw conflict('This email is already registered.');
    return id;
  }

  r.post('/admin/participants', async (req, res) => {
    await sessions.requireAdmin(req, res);
    const body = parse(registerSchema, req.body, REGISTER_MSG);
    await withTx(pool, c => insertParticipant(c, body, true));
    stateCache.invalidate();
    res.status(201).json({ ok: true });
  });

  r.get('/admin/participants/:id', async (req, res) => {
    await sessions.requireAdmin(req, res);
    const result = await pool.query(
      `SELECT id, name, email, college, major, skills, diet, project_id AS "teamId",
              email_verified_at IS NOT NULL AS verified FROM users WHERE id = $1`,
      [idParam(req.params.id)],
    );
    if (!result.rows[0]) throw notFound('Participant not found.');
    res.json(result.rows[0]);
  });

  const teamId = z.number().int().positive().nullable();
  const editSchema = registerSchema.omit({ aiPolicy: true, waiver: true }).extend({
    assignment: z.object({ from: teamId, to: teamId }).strict().optional(),
  });
  r.put('/admin/participants/:id', async (req, res) => {
    await sessions.requireAdmin(req, res);
    const id = idParam(req.params.id);
    const body = parse(editSchema, req.body, REGISTER_MSG);
    await withTx(pool, async c => {
      requirePhase(await getPhase(c, 'FOR SHARE'), ['reg', 'build'], 'Registration is closed.');
      if (body.assignment) await assignTeam(c, id, body.assignment.from, body.assignment.to);
      const current = await c.query('SELECT email FROM users WHERE id = $1 FOR UPDATE', [id]);
      if (!current.rows[0]) throw notFound('Participant not found.');
      await c.query(
        `UPDATE users SET name = $2, email = $3, college = $4, major = $5, skills = $6, diet = $7
          WHERE id = $1`,
        [id, body.name, body.email, body.college, body.major?.trim() || 'Undeclared', body.skills, body.diet?.trim() ?? ''],
      );
      if (current.rows[0].email !== body.email) {
        await c.query('DELETE FROM login_tokens WHERE user_id = $1', [id]);
        await c.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      }
    });
    stateCache.invalidate();
    res.json({ ok: true });
  });

  r.post('/register', limiters.register, async (req, res) => {
    if (await sessions.user(req, res)) {
      throw conflict('You are already registered and signed in. Sign out from My account first.');
    }
    const body = parse(registerSchema, req.body, REGISTER_MSG);
    const result = await withTx(pool, async (c) => {
      const id = await insertParticipant(c, body, false);
      await sessions.startUserSession(res, id, c);
      const token = await issueToken(c, id, 'confirm');
      return { id, token };
    });

    stateCache.invalidate();
    const url = link(result.token);
    send({
      kind: 'confirm',
      to: body.email,
      link: url,
      subject: 'Forge5: confirm your registration',
      ...confirmationContent(url),
    });
    void sessions.sweep();

    const row = await sessions.userById(result.id);
    res.status(201).json(await meBody(pool, row, await sessions.isAdmin(req, res)));
  });

  r.post('/auth/link', limiters.authLink, async (req, res) => {
    const { email } = parse(z.object({ email: emailSchema }).strict(), req.body, {
      email: 'Enter a valid email address.',
    });
    if (!limiters.emailLinkAllowed(email)) {
      res.status(429).json({ error: 'Too many sign-in links for this address — try again in 15 minutes.' });
      return;
    }
    // Same work whether or not the account exists (no timing oracle): always mint and hash a token,
    // and do exactly one DB round-trip that inserts it only if the email is registered.
    const token = newToken();
    const ins = await pool.query<{ user_id: number }>(
      `INSERT INTO login_tokens (token_hash, user_id, purpose, expires_at)
       SELECT $1, u.id, 'signin', now() + make_interval(secs => $3)
         FROM users u WHERE u.email = $2 FOR SHARE
       RETURNING user_id`,
      [hashToken(token), email, SIGNIN_TTL_S],
    );
    if (ins.rows[0]) {
      const url = link(token);
      send({
        kind: 'signin',
        to: email,
        link: url,
        subject: 'Forge5: your sign-in link',
        text:
          `Use this link to sign in to the Forge5 portal. It works once and expires in 20 minutes:\n${url}\n\n` +
          `If you did not ask for it, ignore this email — nobody can sign in without the link.\n`,
      });
    }
    res.json({ ok: true });
  });

  r.post('/auth/redeem', limiters.authRedeem, async (req, res) => {
    const { token } = parse(
      z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/) }).strict(),
      req.body,
      {},
      'That sign-in link is invalid or has expired. Request a new one.',
    );
    const userId = await withTx(pool, async (c) => {
      // Lock the account first so concurrent redemptions cannot both win.
      const tokenHash = hashToken(token);
      const account = await c.query<{ id: number }>(
        `SELECT u.id FROM users u JOIN login_tokens t ON t.user_id = u.id
          WHERE t.token_hash = $1 AND t.used_at IS NULL AND t.expires_at > now()
          FOR UPDATE OF u`,
        [tokenHash],
      );
      const id = account.rows[0]?.id;
      if (!id) throw bad('That sign-in link is invalid or has expired. Request a new one.');
      const used = await c.query(
        `UPDATE login_tokens SET used_at = now()
          WHERE user_id = $1 AND used_at IS NULL AND expires_at > now()
          RETURNING token_hash`,
        [id],
      );
      if (!used.rows.some((row) => row.token_hash === tokenHash)) {
        throw bad('That sign-in link is invalid or has expired. Request a new one.');
      }
      await c.query('UPDATE users SET email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $1', [id]);
      // An unverified registration cookie must never inherit the mailbox owner's privileges.
      await c.query('DELETE FROM sessions WHERE user_id = $1', [id]);
      await sessions.endUserSession(req, res, c);
      await sessions.startUserSession(res, id, c);
      return id;
    });
    stateCache.invalidate();
    void sessions.sweep();
    const row = await sessions.userById(userId);
    res.json(await meBody(pool, row, await sessions.isAdmin(req, res)));
  });

  r.post('/auth/logout', async (req, res) => {
    await sessions.endUserSession(req, res);
    res.json({ ok: true });
  });

  return r;
}

