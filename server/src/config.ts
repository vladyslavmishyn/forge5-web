import { z } from 'zod';

export interface Config {
  databaseUrl: string;
  databaseSsl: boolean;
  port: number;
  isProduction: boolean;
  /** Public origin, e.g. https://forge5.example.com (no trailing slash). */
  appUrl: string;
  /** Origins accepted by the CSRF Origin check. */
  allowedOrigins: string[];
  trustProxy: number;
  /** null when admin sign-in is disabled. */
  adminPassword: string | null;
  smtpUrl: string | null;
  gmail: { clientId: string; clientSecret: string; refreshToken: string } | null;
  mailFrom: string;
}

export class ConfigError extends Error {}

const boolish = z
  .enum(['true', 'false', '1', '0', 'yes', 'no', ''])
  .transform((v) => (v === '' ? undefined : v === 'true' || v === '1' || v === 'yes'));

const envSchema = z.object({
  DATABASE_URL: z
    .string({ error: 'is required (e.g. postgres://localhost:5432/forge5)' })
    .min(1, 'is required (e.g. postgres://localhost:5432/forge5)'),
  DATABASE_SSL: boolish.optional(),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.string().optional(),
  APP_URL: z.string().optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
  ADMIN_PASSWORD: z.string().optional(),
  SMTP_URL: z.string().optional(),
  GMAIL_CLIENT_ID: z.string().trim().optional(),
  GMAIL_CLIENT_SECRET: z.string().trim().optional(),
  GMAIL_REFRESH_TOKEN: z.string().trim().optional(),
  MAIL_FROM: z.string().optional(),
});

export interface ConfigWarnings {
  warnings: string[];
}

/**
 * Parse and validate configuration from an environment object. Throws ConfigError with a readable
 * message on any problem. Returns non-fatal warnings alongside the config.
 */
export function loadConfig(env: Record<string, string | undefined> = process.env): Config & ConfigWarnings {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.') || 'env'}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid configuration — ${msg}`);
  }
  const e = parsed.data;
  const isProduction = e.NODE_ENV === 'production';
  const warnings: string[] = [];

  // APP_URL
  const rawAppUrl = e.APP_URL?.trim() || (isProduction ? '' : 'http://localhost:5173');
  if (!rawAppUrl) throw new ConfigError('APP_URL is required in production (e.g. https://forge5.example.com)');
  let appOrigin: string;
  try {
    const u = new URL(rawAppUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    appOrigin = u.origin;
  } catch {
    throw new ConfigError(`APP_URL must be an absolute http(s) URL, got "${rawAppUrl}"`);
  }
  if (isProduction && !appOrigin.startsWith('https://')) {
    throw new ConfigError('Production APP_URL must use HTTPS.');
  }
  const allowedOrigins = [appOrigin];
  if (!isProduction) {
    for (const o of ['http://localhost:5173', 'http://localhost:3000']) {
      if (!allowedOrigins.includes(o)) allowedOrigins.push(o);
    }
  }

  // ADMIN_PASSWORD
  let adminPassword: string | null = e.ADMIN_PASSWORD ?? null;
  if (!adminPassword) {
    adminPassword = null;
    warnings.push('ADMIN_PASSWORD is not set — admin sign-in is disabled.');
  } else if (adminPassword.length < 16 || adminPassword === 'change-me-to-a-long-random-string') {
    if (isProduction) throw new ConfigError('ADMIN_PASSWORD must be at least 16 characters in production and cannot be the sample password.');
    adminPassword = null;
    warnings.push('ADMIN_PASSWORD is too short or uses the sample value — admin sign-in is disabled.');
  }

  const smtpUrl = e.SMTP_URL?.trim() || null;
  const { GMAIL_CLIENT_ID: clientId, GMAIL_CLIENT_SECRET: clientSecret, GMAIL_REFRESH_TOKEN: refreshToken } = e;
  const gmail = clientId && clientSecret && refreshToken ? { clientId, clientSecret, refreshToken } : null;
  if ((clientId || clientSecret || refreshToken) && !gmail) {
    throw new ConfigError('Gmail requires GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and GMAIL_REFRESH_TOKEN.');
  }
  if (gmail && (smtpUrl || !e.MAIL_FROM?.trim())) {
    throw new ConfigError('Set MAIL_FROM and remove SMTP_URL when using Gmail.');
  }
  if (isProduction && ((!gmail && !smtpUrl) || !e.MAIL_FROM?.trim())) {
    throw new ConfigError('Production requires Gmail OAuth or SMTP_URL, plus MAIL_FROM.');
  }
  if (smtpUrl && (!z.url({ protocol: /^smtps?$/ }).safeParse(smtpUrl).success || !new URL(smtpUrl).hostname)) {
    throw new ConfigError('SMTP_URL must be an SMTP or SMTPS URL.');
  }
  if (!smtpUrl && !gmail) warnings.push('Development email links will be printed to the console.');

  return {
    databaseUrl: e.DATABASE_URL,
    databaseSsl: e.DATABASE_SSL ?? false,
    port: e.PORT,
    isProduction,
    appUrl: appOrigin,
    allowedOrigins,
    trustProxy: e.TRUST_PROXY,
    adminPassword,
    smtpUrl,
    gmail,
    mailFrom: e.MAIL_FROM?.trim() || 'Forge5 <no-reply@localhost>',
    warnings,
  };
}
