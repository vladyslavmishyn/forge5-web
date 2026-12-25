// Constants shared by the client (web/) and the server (server/).
// Keep this file free of imports so both toolchains can consume it.

export const PHASES = ['reg', 'build', 'vote', 'result'] as const;
export type Phase = (typeof PHASES)[number];

export const PHASE_LABEL: Record<Phase, string> = {
  reg: 'Registration open',
  build: 'Build in progress',
  vote: 'Voting open',
  result: 'Results announced',
};

export const FIELDS = [
  { k: 'cs', n: 'Computer Science', c: 't-cs' },
  { k: 'bio', n: 'Biology', c: 't-bio' },
  { k: 'env', n: 'Environmental', c: 't-env' },
  { k: 'hum', n: 'Humanities', c: 't-hum' },
  { k: 'art', n: 'Art & Music', c: 't-art' },
  { k: 'soc', n: 'Social Science', c: 't-soc' },
  { k: 'phy', n: 'Physics & Math', c: 't-phy' },
] as const;
export type FieldKey = (typeof FIELDS)[number]['k'];
export const FIELD_KEYS: readonly string[] = FIELDS.map((f) => f.k);

export const SKILLS: readonly string[] = [
  'Python', 'Web / JS', 'Embedded C', 'Data & stats', 'Design',
  'Hardware', 'Writing', 'Field research', 'Audio', 'Never coded before',
];

export const INSTITUTIONS: readonly string[] = [
  'Kenyon College',
  'Denison University',
  'Oberlin College',
  'Ohio Wesleyan University',
  'The College of Wooster',
  'Other institution',
];

export const MAX_VOTES = 3;
export const TEAM_EQUIPMENT_LIMIT = 5;
export const TEAM_CAP_MIN = 2;
export const TEAM_CAP_MAX = 5;

/** Display code for a project id, e.g. 7 -> "P-07". */
export function projectCode(id: number): string {
  return 'P-' + String(id).padStart(2, '0');
}

// Accept a single mailbox, including quoted local parts and international domains.
// The SMTP envelope must contain one recipient even when the local part contains punctuation.
const atom = /^[a-z0-9!#$%&'*+/=?^_`{|}~\p{L}\p{M}\p{N}\p{S}-]+$/iu;
const quoted = /^"(?:[^"\\]|\\[ -~])*"$/u;
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const encoder = new TextEncoder();

export function normalizeEmail(value: string): string | null {
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const raw = value.trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return null;
  const local = raw.slice(0, at).toLowerCase();
  const domain = raw.slice(at + 1);
  if (encoder.encode(local).length > 64) return null;
  if (!quoted.test(local) && (/[<>]/.test(local) || !local.split('.').every((part) => atom.test(part)))) return null;
  // Restrict URL input to domain characters so paths, credentials and ports cannot be dropped.
  if (!/^[\p{L}\p{M}\p{N}.-]+$/u.test(domain)) return null;
  try {
    const host = new URL('https://' + domain).hostname;
    const address = local + '@' + host;
    return dnsName.test(host) && encoder.encode(address).length <= 254 ? address : null;
  } catch {
    return null;
  }
}
