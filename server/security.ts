import crypto from 'node:crypto';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { argon2Verify, argon2id } from 'hash-wasm';
import sanitizeHtml from 'sanitize-html';
import type { PadExpirationOption } from '../shared/types.ts';

const SLUG_REGEX = /^[A-Za-z0-9_-]{6,32}$/;
// Unambiguous Crockford-inspired uppercase alphabet (excludes 0/O, 1/I/L)
const SECRET_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export function generatePadSlug(): string {
  return crypto.randomBytes(9).toString('base64url');
}

export function generateSecretCode(prefix: 'OP' | 'CO' = 'OP'): string {
  const bytes = crypto.randomBytes(15);
  let chars = '';
  for (let i = 0; i < 15; i++) {
    chars += SECRET_CODE_ALPHABET[bytes[i] % SECRET_CODE_ALPHABET.length];
  }
  return `${prefix}-${chars.slice(0, 5)}-${chars.slice(5, 10)}-${chars.slice(10, 15)}`;
}

export function normalizeSecretCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function hashSecretCode(rawCode: string): string {
  const normalized = normalizeSecretCode(rawCode);
  return crypto.createHash('sha256').update(`openpad:secret:${normalized}`, 'utf8').digest('hex');
}

export function generateCapabilityToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateId(): string {
  return crypto.randomUUID();
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

export function safeEqualHash(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
  } catch {
    return false;
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return argon2id({
    password,
    salt,
    parallelism: 1,
    iterations: 3,
    memorySize: 16384,
    hashLength: 32,
    outputType: 'encoded',
  });
}

export async function verifyPassword(password: string, encodedHash: string): Promise<boolean> {
  if (!encodedHash) return false;
  try {
    return await argon2Verify({ password, hash: encodedHash });
  } catch {
    return false;
  }
}

export const SESSION_COOKIE_NAME = 'op_sess';

export function ownerCookieName(slug: string): string {
  return `op_own_${slug}`;
}

export function accessCookieName(slug: string): string {
  return `op_acc_${slug}`;
}

export function buildCookieOptions(maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
    maxAge: maxAgeMs,
  };
}

export function setSecureCapabilityCookie(
  res: Response,
  name: string,
  value: string,
  maxAgeMs = 1000 * 60 * 60 * 24 * 30,
): void {
  res.cookie(name, value, buildCookieOptions(maxAgeMs));
}

export function clearSecureCapabilityCookie(res: Response, name: string): void {
  res.clearCookie(name, {
    httpOnly: true,
    secure: true,
    sameSite: 'none',
    partitioned: true,
    path: '/',
  });
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      result[key] = decodeURIComponent(val);
    } catch {
      result[key] = val;
    }
  }
  return result;
}

export function computeExpiresAt(
  option?: PadExpirationOption,
  customIso?: string | null,
): string | null {
  if (!option || option === 'never') return null;
  if (option === 'custom') {
    if (!customIso) return null;
    const parsed = new Date(customIso);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw new Error('Custom expiration date must be in the future.');
    }
    return parsed.toISOString();
  }
  const now = Date.now();
  const durations: Record<'1d' | '7d' | '30d', number> = {
    '1d': 1000 * 60 * 60 * 24,
    '7d': 1000 * 60 * 60 * 24 * 7,
    '30d': 1000 * 60 * 60 * 24 * 30,
  };
  return new Date(now + durations[option]).toISOString();
}

export function sanitizeRichHtml(rawHtml: string): string {
  return sanitizeHtml(rawHtml, {
    allowedTags: [
      'p',
      'br',
      'strong',
      'b',
      'em',
      'i',
      'u',
      's',
      'h1',
      'h2',
      'h3',
      'h4',
      'ul',
      'ol',
      'li',
      'blockquote',
      'pre',
      'code',
      'a',
      'hr',
    ],
    allowedAttributes: {
      a: ['href', 'target', 'rel'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    transformTags: {
      a: sanitizeHtml.simpleTransform('a', {
        rel: 'noopener noreferrer nofollow',
        target: '_blank',
      }),
    },
  });
}

export function isOriginAllowed(req: Request): boolean {
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;
  const hasCustomHeader = req.headers['x-requested-with'] === 'OpenPad';

  if (origin) {
    try {
      const originHost = new URL(origin).host;
      if (host && originHost === host) return true;
      const extra = (process.env.OPENPAD_ALLOWED_ORIGINS || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (extra.includes(origin)) return true;
      if (process.env.APP_URL) {
        try {
          if (new URL(process.env.APP_URL).origin === origin) return true;
        } catch {
          // ignore invalid APP_URL
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  if (hasCustomHeader) return true;
  if (req.headers.referer && host) {
    try {
      return new URL(req.headers.referer).host === host;
    } catch {
      return false;
    }
  }
  return !req.headers.cookie;
}

export function csrfProtectionMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  if (!isOriginAllowed(req)) {
    res.status(403).json({ error: 'Cross-origin request rejected by security policy.' });
    return;
  }
  next();
}

const ANONYMOUS_ANIMALS = [
  'Fox',
  'Heron',
  'Finch',
  'Lynx',
  'Wren',
  'Otter',
  'Crane',
  'Owl',
  'Swift',
  'Badger',
  'Hare',
  'Robin',
];
const ANONYMOUS_TONES = ['Cobalt', 'Amber', 'Emerald', 'Crimson', 'Indigo', 'Teal', 'Slate', 'Coral'];
const COLLABORATOR_COLORS = [
  '#2563EB',
  '#D97706',
  '#059669',
  '#DC2626',
  '#7C3AED',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
];

export function generateAnonymousPersona(): { displayName: string; color: string } {
  const tone = ANONYMOUS_TONES[crypto.randomInt(ANONYMOUS_TONES.length)];
  const animal = ANONYMOUS_ANIMALS[crypto.randomInt(ANONYMOUS_ANIMALS.length)];
  const color = COLLABORATOR_COLORS[crypto.randomInt(COLLABORATOR_COLORS.length)];
  return { displayName: `${tone} ${animal}`, color };
}
