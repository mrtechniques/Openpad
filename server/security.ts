import crypto from 'node:crypto';
import type { CookieOptions, NextFunction, Request, Response } from 'express';
import { argon2Verify, argon2id } from 'hash-wasm';
import sanitizeHtml from 'sanitize-html';
import type { PadExpirationOption } from '../shared/types.ts';

const SLUG_REGEX = /^[A-Za-z0-9_-]{6,32}$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_REGEX.test(slug);
}

export function generatePadSlug(): string {
  // 9 random bytes -> 12 URL-safe base64url chars (~72 bits of entropy)
  return crypto.randomBytes(9).toString('base64url');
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
    memorySize: 16384, // 16 MB balanced for interactive server responsiveness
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

export function computeExpiresAt(option?: PadExpirationOption): string | null {
  if (!option || option === 'never') return null;
  const now = Date.now();
  const durations: Record<Exclude<PadExpirationOption, 'never'>, number> = {
    '1h': 1000 * 60 * 60,
    '24h': 1000 * 60 * 60 * 24,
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

  // If browser sends an Origin header, enforce host match or explicit allowlist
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

  // Non-browser API clients or same-origin requests with X-Requested-With
  if (hasCustomHeader) return true;
  if (req.headers.referer && host) {
    try {
      return new URL(req.headers.referer).host === host;
    } catch {
      return false;
    }
  }
  // Allow when neither Origin nor Referer is present only if running non-browser test/CLI with custom header or non-cookie endpoint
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
