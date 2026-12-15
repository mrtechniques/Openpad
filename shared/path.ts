const SEGMENT_REGEX = /^[A-Za-z0-9_-]{1,64}$/;

const RESERVED_ROOT_SEGMENTS = new Set([
  'api',
  'socket.io',
  'assets',
  'src',
  'node_modules',
  'favicon.ico',
  'robots.txt',
  'sitemap.xml',
  'root',
]);

export type CanonicalPathResult =
  | {
      ok: true;
      canonicalPath: string;
      displayPath: string;
      segments: string[];
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Validates and normalizes an OpenPad URL path into a canonical document identifier.
 * Examples:
 *  - "/" -> canonicalPath: "root", displayPath: "/"
 *  - "/123" -> canonicalPath: "123", displayPath: "/123"
 *  - "/aj/23" -> canonicalPath: "aj/23", displayPath: "/aj/23"
 */
export function parseCanonicalPath(rawInput: string): CanonicalPathResult {
  if (typeof rawInput !== 'string') {
    return { ok: false, error: 'Invalid document path.' };
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(rawInput);
  } catch {
    return { ok: false, error: 'Malformed URL encoding in document path.' };
  }

  if (decoded.includes('\0') || decoded.includes('\\')) {
    return { ok: false, error: 'Invalid characters in document path.' };
  }

  // Strip query/hash if accidentally passed
  const cleanRaw = decoded.split('?')[0].split('#')[0].trim();

  if (cleanRaw === '' || cleanRaw === '/') {
    return {
      ok: true,
      canonicalPath: 'root',
      displayPath: '/',
      segments: [],
    };
  }

  if (cleanRaw.length > 220) {
    return { ok: false, error: 'Document path exceeds maximum length (220 characters).' };
  }

  // Strip single leading and single trailing slash; reject internal empty segments (e.g. //)
  let trimmed = cleanRaw.startsWith('/') ? cleanRaw.slice(1) : cleanRaw;
  if (trimmed.endsWith('/')) {
    trimmed = trimmed.slice(0, -1);
  }

  if (trimmed === '') {
    return {
      ok: true,
      canonicalPath: 'root',
      displayPath: '/',
      segments: [],
    };
  }

  const segments = trimmed.split('/');
  if (segments.length > 12) {
    return { ok: false, error: 'Document path depth cannot exceed 12 segments.' };
  }

  for (const seg of segments) {
    if (seg === '') {
      return { ok: false, error: 'Document path cannot contain empty segments.' };
    }
    if (seg === '.' || seg === '..') {
      return { ok: false, error: 'Path traversal segments are not permitted.' };
    }
    if (!SEGMENT_REGEX.test(seg)) {
      return {
        ok: false,
        error:
          'Paths may only contain letters, numbers, hyphens, underscores, and forward slashes.',
      };
    }
  }

  const firstLower = segments[0].toLowerCase();
  if (firstLower.startsWith('@') || RESERVED_ROOT_SEGMENTS.has(firstLower)) {
    return {
      ok: false,
      error: `The path "${segments[0]}" is reserved by the application.`,
    };
  }

  const canonicalPath = segments.join('/');
  return {
    ok: true,
    canonicalPath,
    displayPath: `/${canonicalPath}`,
    segments,
  };
}
