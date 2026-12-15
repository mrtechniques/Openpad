import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as Y from 'yjs';
import { z } from 'zod';
import { parseCanonicalPath } from '../shared/path.ts';
import type { AnonymousSessionInfo, SessionRole } from '../shared/types.ts';
import type { CollaborationManager } from './collab.ts';
import type { AnonymousSessionRecord, OpenPadDatabase } from './db.ts';
import {
  SESSION_COOKIE_NAME,
  accessCookieName,
  clearSecureCapabilityCookie,
  computeExpiresAt,
  csrfProtectionMiddleware,
  generateAnonymousPersona,
  generateCapabilityToken,
  generateId,
  generateRecoveryKey,
  hashPassword,
  hashRecoveryKey,
  hashToken,
  ownerCookieName,
  safeEqualHash,
  setSecureCapabilityCookie,
  verifyPassword,
} from './security.ts';

const OWNER_COOKIE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 180;
const SESSION_COOKIE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 30;
const ACCESS_COOKIE_MAX_AGE_MS = 1000 * 60 * 60 * 24 * 7;

const resolvePadSchema = z.object({
  path: z.string().max(260),
  inviteToken: z.string().trim().min(8).max(160).optional(),
});

const updatePadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  editorMode: z.enum(['PLAIN', 'RICH']).optional(),
  visibility: z.enum(['PRIVATE', 'UNLISTED', 'PUBLIC', 'PASSWORD_PROTECTED']).optional(),
  password: z.string().min(4).max(128).optional(),
  disablePassword: z.boolean().optional(),
  collaborationEnabled: z.boolean().optional(),
  linkAccessEnabled: z.boolean().optional(),
  allowEditing: z.boolean().optional(),
  autoSaveEnabled: z.boolean().optional(),
  expiration: z.enum(['never', '1d', '7d', '30d', 'custom']).optional(),
  customExpiresAt: z.string().nullable().optional(),
});

const unlockPadSchema = z.object({
  password: z.string().min(1).max(128),
});

const recoverOwnerSchema = z.object({
  recoveryKey: z.string().trim().min(8).max(64),
});

const inviteActionSchema = z.object({
  action: z.enum(['generate', 'revoke']),
  permission: z.enum(['READ', 'EDIT']).optional(),
});

const createSnapshotSchema = z.object({
  summary: z.string().trim().min(1).max(120).optional(),
});

const updatePersonaSchema = z.object({
  displayName: z.string().trim().min(1).max(32).optional(),
  color: z
    .string()
    .regex(/^#[0-9A-Fa-f]{6}$/)
    .optional(),
});

function toSessionInfo(s: AnonymousSessionRecord, role: SessionRole = 'COLLABORATOR'): AnonymousSessionInfo {
  return {
    id: s.id,
    role,
    displayName: s.displayName,
    color: s.color,
    expiresAt: s.expiresAt,
  };
}

function ensureAnonymousSession(
  req: Request,
  res: Response,
  db: OpenPadDatabase,
): AnonymousSessionRecord {
  const cookies = (req.cookies || {}) as Record<string, string>;
  const existingToken = cookies[SESSION_COOKIE_NAME];
  if (existingToken) {
    const existing = db.getAnonymousSessionByTokenHash(hashToken(existingToken));
    if (existing) return existing;
  }

  const rawToken = generateCapabilityToken();
  const persona = generateAnonymousPersona();
  const expiresAt = new Date(Date.now() + SESSION_COOKIE_MAX_AGE_MS).toISOString();
  const session = db.createAnonymousSession({
    tokenHash: hashToken(rawToken),
    displayName: persona.displayName,
    color: persona.color,
    expiresAt,
  });
  setSecureCapabilityCookie(res, SESSION_COOKIE_NAME, rawToken, SESSION_COOKIE_MAX_AGE_MS);
  return session;
}

export function createApiRouter(db: OpenPadDatabase, collab: CollaborationManager): Router {
  const router = Router();

  const resolveLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many requests. Please wait a moment.' },
  });

  const authLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many verification attempts. Please wait before trying again.' },
  });

  const mutationLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Rate limit exceeded. Please slow down.' },
  });

  router.use(csrfProtectionMiddleware);

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Get or initialize anonymous participant persona
  router.get('/session', (req, res) => {
    db.purgeExpiredPads();
    const session = ensureAnonymousSession(req, res, db);
    res.json({ session: toSessionInfo(session) });
  });

  // Update active session persona (name/color)
  router.patch('/session/persona', mutationLimiter, (req, res) => {
    const session = ensureAnonymousSession(req, res, db);
    const parsed = updatePersonaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid participant profile settings.' });
      return;
    }

    db.updateAnonymousSessionPersona(session.id, parsed.data);
    const rawToken = ((req.cookies || {}) as Record<string, string>)[SESSION_COOKIE_NAME];
    const refreshed = rawToken ? db.getAnonymousSessionByTokenHash(hashToken(rawToken)) : null;
    res.json({ session: toSessionInfo(refreshed || session) });
  });

  // Reset anonymous participant identity
  router.post('/session/reset', mutationLimiter, (req, res) => {
    const cookies = (req.cookies || {}) as Record<string, string>;
    const existingToken = cookies[SESSION_COOKIE_NAME];
    if (existingToken) {
      db.deleteAnonymousSessionByTokenHash(hashToken(existingToken));
    }

    const rawToken = generateCapabilityToken();
    const persona = generateAnonymousPersona();
    const expiresAt = new Date(Date.now() + SESSION_COOKIE_MAX_AGE_MS).toISOString();
    const session = db.createAnonymousSession({
      tokenHash: hashToken(rawToken),
      displayName: persona.displayName,
      color: persona.color,
      expiresAt,
    });
    setSecureCapabilityCookie(res, SESSION_COOKIE_NAME, rawToken, SESSION_COOKIE_MAX_AGE_MS);
    res.json({ session: toSessionInfo(session) });
  });

  // Resolve any valid URL path -> retrieve existing document or atomically create a new one
  router.post('/pads/resolve', resolveLimiter, (req, res) => {
    db.purgeExpiredPads();

    const parsedBody = resolvePadSchema.safeParse(req.body || {});
    if (!parsedBody.success) {
      res.status(400).json({ error: 'Invalid document path request.' });
      return;
    }

    const parsedPath = parseCanonicalPath(parsedBody.data.path);
    if (!parsedPath.ok) {
      res.status(400).json({ error: parsedPath.error });
      return;
    }

    const session = ensureAnonymousSession(req, res, db);

    const initialDoc = new Y.Doc();
    const initialYjsState = Y.encodeStateAsUpdate(initialDoc);
    initialDoc.destroy();

    const ownerToken = generateCapabilityToken();
    const ownerTokenHash = hashToken(ownerToken);
    const defaultTitle =
      parsedPath.canonicalPath === 'root' ? 'OpenPad' : parsedPath.displayPath;

    const { pad, created } = db.resolveOrCreatePad({
      id: generateId(),
      canonicalPath: parsedPath.canonicalPath,
      title: defaultTitle,
      editorMode: 'PLAIN',
      ownerTokenHash,
      initialYjsState,
    });

    const effectiveCookies: Record<string, string> = {
      ...((req.cookies || {}) as Record<string, string>),
    };

    if (created) {
      setSecureCapabilityCookie(res, ownerCookieName(pad.id), ownerToken, OWNER_COOKIE_MAX_AGE_MS);
      effectiveCookies[ownerCookieName(pad.id)] = ownerToken;
    }

    // Redeem invite token if supplied in URL query (?invite=...)
    if (parsedBody.data.inviteToken) {
      const inviteHash = hashToken(parsedBody.data.inviteToken);
      const grant = db.getAccessGrant(pad.id, inviteHash);
      if (grant && grant.accessType === 'INVITE_SESSION') {
        setSecureCapabilityCookie(
          res,
          accessCookieName(pad.id),
          parsedBody.data.inviteToken,
          ACCESS_COOKIE_MAX_AGE_MS,
        );
        effectiveCookies[accessCookieName(pad.id)] = parsedBody.data.inviteToken;
      }
    }

    const access = collab.resolveAccess(pad, effectiveCookies);

    res.status(created ? 201 : 200).json({
      pad: collab.toSafeMetadata(pad),
      created,
      locked: access.locked,
      requiresOwnerAuth: access.requiresOwnerAuth,
      isOwner: access.isOwner,
      canEdit: access.canEdit,
      hasAccess: access.hasAccess,
      session: toSessionInfo(session, access.role),
    });
  });

  // Verify Argon2id password for Password Protected pads
  router.post('/pads/:id/unlock', authLimiter, async (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'This document does not exist or has expired.' });
      return;
    }

    const session = ensureAnonymousSession(req, res, db);

    if (pad.visibility !== 'PASSWORD_PROTECTED') {
      const access = collab.resolveAccess(pad, (req.cookies || {}) as Record<string, string>);
      res.json({
        unlocked: access.hasAccess,
        pad: collab.toSafeMetadata(pad),
        isOwner: access.isOwner,
        canEdit: access.canEdit,
        session: toSessionInfo(session, access.role),
      });
      return;
    }

    if (!pad.linkAccessEnabled || !pad.collaborationEnabled) {
      res.status(403).json({ error: 'Link access is currently disabled for this document.' });
      return;
    }

    const parsed = unlockPadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Password is required.' });
      return;
    }

    const valid = await verifyPassword(parsed.data.password, pad.passwordHash || '');
    if (!valid) {
      res.status(401).json({ error: 'Incorrect password.' });
      return;
    }

    const accessToken = generateCapabilityToken();
    const grantExpiry = new Date(Date.now() + ACCESS_COOKIE_MAX_AGE_MS).toISOString();
    db.createAccessGrant(
      pad.id,
      hashToken(accessToken),
      'PASSWORD_GRANT',
      pad.allowEditing ? 'EDIT' : 'READ',
      grantExpiry,
    );

    db.logActivity(pad.id, 'PAD_UNLOCKED', 'visitor', {});
    setSecureCapabilityCookie(res, accessCookieName(pad.id), accessToken, ACCESS_COOKIE_MAX_AGE_MS);

    res.json({
      unlocked: true,
      pad: collab.toSafeMetadata(pad),
      isOwner: false,
      canEdit: pad.allowEditing,
      session: toSessionInfo(session, 'COLLABORATOR'),
    });
  });

  // Update pad settings (Owner only)
  router.patch('/pads/:id', mutationLimiter, async (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can modify these settings.' });
      return;
    }

    const parsed = updatePadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update fields.' });
      return;
    }

    const {
      title,
      editorMode,
      visibility,
      password,
      disablePassword,
      collaborationEnabled,
      linkAccessEnabled,
      allowEditing,
      autoSaveEnabled,
      expiration,
      customExpiresAt,
    } = parsed.data;

    if (visibility === 'PASSWORD_PROTECTED' && !pad.passwordHash && !password) {
      res.status(400).json({ error: 'Please provide a password to enable password protection.' });
      return;
    }

    let passwordHash: string | null | undefined = undefined;
    let hasPasswordUpdate = false;

    if (disablePassword || (visibility && visibility !== 'PASSWORD_PROTECTED')) {
      passwordHash = null;
      hasPasswordUpdate = true;
    } else if (password) {
      passwordHash = await hashPassword(password);
      hasPasswordUpdate = true;
    }

    let nextExpiresAt: string | null | undefined = undefined;
    if (expiration !== undefined) {
      try {
        nextExpiresAt = computeExpiresAt(expiration, customExpiresAt);
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid expiration date.' });
        return;
      }
    }

    let resolvedLinkAccess = linkAccessEnabled;
    if (resolvedLinkAccess === undefined && visibility && visibility !== pad.visibility) {
      resolvedLinkAccess = visibility !== 'PRIVATE';
    }

    if (editorMode && editorMode !== pad.editorMode) {
      collab.migrateEditorMode(pad, pad.editorMode, editorMode);
    }

    const updated = db.updatePadSettings(pad.id, {
      title,
      editorMode,
      visibility,
      passwordHash,
      hasPasswordUpdate,
      collaborationEnabled,
      linkAccessEnabled: resolvedLinkAccess,
      allowEditing,
      autoSaveEnabled,
      expiresAt: nextExpiresAt,
      hasExpirationUpdate: expiration !== undefined,
    });

    if (!updated) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    db.logActivity(pad.id, 'PAD_UPDATED', 'owner', {
      titleChanged: title !== undefined,
      editorMode: updated.editorMode,
      visibility: updated.visibility,
      collaborationEnabled: updated.collaborationEnabled,
      linkAccessEnabled: updated.linkAccessEnabled,
      allowEditing: updated.allowEditing,
    });

    collab.enforcePolicyUpdate(updated);
    res.json({ pad: collab.toSafeMetadata(updated) });
  });

  // Generate or rotate Owner Recovery Key (Owner only)
  router.post('/pads/:id/recovery-key', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can generate a recovery key.' });
      return;
    }

    const recoveryKey = generateRecoveryKey();
    const updated = db.updatePadSettings(pad.id, {
      recoveryKeyHash: hashRecoveryKey(recoveryKey),
      hasRecoveryKeyUpdate: true,
    });
    if (!updated) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    db.logActivity(pad.id, 'RECOVERY_KEY_GENERATED', 'owner', {});
    res.json({
      recoveryKey,
      pad: collab.toSafeMetadata(updated),
    });
  });

  // Recover ownership if owner lost cookies using the Owner Recovery Key
  router.post('/pads/:id/recover', authLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    if (!pad.recoveryKeyHash) {
      res.status(403).json({ error: 'No recovery key has been configured for this document.' });
      return;
    }

    const parsed = recoverOwnerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid recovery key.' });
      return;
    }

    const submittedHash = hashRecoveryKey(parsed.data.recoveryKey);
    if (!safeEqualHash(submittedHash, pad.recoveryKeyHash)) {
      res.status(401).json({ error: 'Invalid recovery key.' });
      return;
    }

    const session = ensureAnonymousSession(req, res, db);
    const newOwnerToken = generateCapabilityToken();
    const updated = db.updatePadSettings(pad.id, {
      ownerTokenHash: hashToken(newOwnerToken),
    });
    if (!updated) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    setSecureCapabilityCookie(res, ownerCookieName(pad.id), newOwnerToken, OWNER_COOKIE_MAX_AGE_MS);
    db.logActivity(pad.id, 'OWNER_RECOVERED', 'owner', {});
    collab.enforcePolicyUpdate(updated);

    res.json({
      recovered: true,
      pad: collab.toSafeMetadata(updated),
      isOwner: true,
      canEdit: true,
      session: toSessionInfo(session, 'OWNER'),
    });
  });

  // Generate or revoke explicit invite links (for Private / controlled sharing)
  router.post('/pads/:id/invite', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can manage invite links.' });
      return;
    }

    const parsed = inviteActionSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid invite action.' });
      return;
    }

    if (parsed.data.action === 'revoke') {
      db.revokeInviteAccessGrants(pad.id);
      db.logActivity(pad.id, 'INVITE_LINKS_REVOKED', 'owner', {});
      collab.enforcePolicyUpdate(pad);
      res.json({ revoked: true, inviteToken: null });
      return;
    }

    const inviteToken = generateCapabilityToken();
    const expiresAt = new Date(Date.now() + ACCESS_COOKIE_MAX_AGE_MS).toISOString();
    const permission = parsed.data.permission || 'EDIT';
    db.createAccessGrant(pad.id, hashToken(inviteToken), 'INVITE_SESSION', permission, expiresAt);
    db.logActivity(pad.id, 'INVITE_LINK_GENERATED', 'owner', { permission });
    res.json({ inviteToken, permission, expiresAt });
  });

  // Force save live document updates to DB
  router.post('/pads/:id/save', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.hasAccess || !access.canEdit) {
      res.status(403).json({ error: 'Edit authorization required.' });
      return;
    }

    const savedAt = collab.forceSavePad(pad);
    res.json({ saved: true, savedAt });
  });

  // Delete pad permanently (Owner only)
  router.delete('/pads/:id', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can delete this pad.' });
      return;
    }

    collab.notifyPadDeleted(pad.id);
    db.deletePadById(pad.id);
    clearSecureCapabilityCookie(res, ownerCookieName(pad.id));
    clearSecureCapabilityCookie(res, accessCookieName(pad.id));

    res.json({ deleted: true });
  });

  router.get('/pads/:id/snapshots', (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.hasAccess) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const snapshots = db.listSnapshots(pad.id, 50);
    res.json({ snapshots });
  });

  router.post('/pads/:id/snapshots', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.hasAccess || !access.canEdit) {
      res.status(403).json({ error: 'Edit access required to create snapshots.' });
      return;
    }

    const parsed = createSnapshotSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid snapshot summary.' });
      return;
    }

    const snap = collab.createManualSnapshot(pad, parsed.data.summary || 'Manual checkpoint');
    res.status(201).json({
      snapshot: {
        id: snap.id,
        padId: snap.padId,
        version: snap.version,
        summary: snap.summary,
        contentText: snap.contentText,
        contentHtml: snap.contentHtml,
        createdAt: snap.createdAt,
      },
    });
  });

  router.post('/pads/:id/snapshots/:snapshotId/restore', mutationLimiter, (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can restore previous versions.' });
      return;
    }

    const target = db.getSnapshotById(pad.id, req.params.snapshotId);
    if (!target) {
      res.status(404).json({ error: 'Snapshot not found.' });
      return;
    }

    const restored = collab.restoreSnapshot(pad, target);
    res.json({
      snapshot: {
        id: restored.id,
        padId: restored.padId,
        version: restored.version,
        summary: restored.summary,
        contentText: restored.contentText,
        contentHtml: restored.contentHtml,
        createdAt: restored.createdAt,
      },
    });
  });

  router.get('/pads/:id/activity', (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the document owner can inspect document activity.' });
      return;
    }

    const activities = db.listActivities(pad.id, 30);
    res.json({ activities });
  });

  router.get('/pads/:id/content', (req, res) => {
    const pad = db.getPadById(req.params.id);
    if (!pad) {
      res.status(404).json({ error: 'Document not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.hasAccess) {
      res.status(403).json({ error: 'Access denied.' });
      return;
    }

    const content = collab.getLatestPadContent(pad);
    res.json({
      title: pad.title,
      editorMode: pad.editorMode,
      text: content.text,
      html: content.html,
    });
  });

  return router;
}
