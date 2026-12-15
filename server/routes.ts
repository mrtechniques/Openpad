import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as Y from 'yjs';
import { z } from 'zod';
import type { AnonymousSessionInfo } from '../shared/types.ts';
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
  generatePadSlug,
  generateSecretCode,
  hashPassword,
  hashSecretCode,
  hashToken,
  isValidSlug,
  normalizeSecretCode,
  ownerCookieName,
  setSecureCapabilityCookie,
  verifyPassword,
} from './security.ts';

const createPadSchema = z.object({
  title: z.string().trim().max(120).optional(),
  editorMode: z.enum(['PLAIN', 'RICH']).optional(),
});

const enterCodeSchema = z.object({
  secretCode: z.string().trim().min(6).max(64),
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

const collabCodeActionSchema = z.object({
  action: z.enum(['generate', 'revoke']),
});

function toSessionInfo(s: AnonymousSessionRecord): AnonymousSessionInfo {
  return {
    id: s.id,
    padId: s.padId,
    role: s.role,
    canEdit: s.canEdit,
    displayName: s.displayName,
    color: s.color,
    expiresAt: s.expiresAt,
  };
}

export function createApiRouter(db: OpenPadDatabase, collab: CollaborationManager): Router {
  const router = Router();

  const createLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many pads created recently. Please wait a few minutes.' },
  });

  const authLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 25,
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

  // Check current anonymous authenticated session
  router.get('/session', (req, res) => {
    db.purgeExpiredPads();
    const cookies = (req.cookies || {}) as Record<string, string>;
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (!rawSession) {
      res.json({ authenticated: false });
      return;
    }

    const session = db.getAnonymousSessionByTokenHash(hashToken(rawSession));
    if (!session) {
      clearSecureCapabilityCookie(res, SESSION_COOKIE_NAME);
      res.json({ authenticated: false });
      return;
    }

    const pad = db.getPadById(session.padId);
    if (!pad) {
      db.deleteAnonymousSessionByTokenHash(hashToken(rawSession));
      clearSecureCapabilityCookie(res, SESSION_COOKIE_NAME);
      res.json({ authenticated: false });
      return;
    }

    // If collaborator session and collaboration was disabled, revoke access
    if (session.role === 'COLLABORATOR' && !pad.collaborationEnabled) {
      res.json({ authenticated: false });
      return;
    }

    res.json({
      authenticated: true,
      pad: collab.toSafeMetadata(pad),
      session: toSessionInfo(session),
    });
  });

  // Create a new pad with a cryptographically secure random secret code
  router.post('/auth/create-pad', createLimiter, (req, res) => {
    const parsed = createPadSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid pad parameters.' });
      return;
    }

    let slug = generatePadSlug();
    for (let i = 0; i < 5; i++) {
      if (!db.getPadBySlug(slug)) break;
      slug = generatePadSlug();
    }

    const secretCode = generateSecretCode('OP');
    const ownerCodeHash = hashSecretCode(secretCode);

    const initialDoc = new Y.Doc();
    const initialYjsState = Y.encodeStateAsUpdate(initialDoc);
    initialDoc.destroy();

    const cleanTitle = parsed.data.title && parsed.data.title.length > 0 ? parsed.data.title : 'Untitled Pad';
    const editorMode = parsed.data.editorMode ?? 'PLAIN';

    const pad = db.createPad({
      id: generateId(),
      slug,
      title: cleanTitle,
      editorMode,
      visibility: 'PRIVATE',
      ownerCodeHash,
      collaborationEnabled: true,
      linkAccessEnabled: false,
      allowEditing: true,
      autoSaveEnabled: true,
      expiresAt: null,
      initialYjsState,
    });

    const sessionToken = generateCapabilityToken();
    const persona = generateAnonymousPersona();
    const sessionExpiry = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
    const session = db.createAnonymousSession({
      padId: pad.id,
      sessionTokenHash: hashToken(sessionToken),
      role: 'OWNER',
      canEdit: true,
      displayName: persona.displayName,
      color: persona.color,
      expiresAt: sessionExpiry,
    });

    setSecureCapabilityCookie(res, SESSION_COOKIE_NAME, sessionToken);

    res.status(201).json({
      pad: collab.toSafeMetadata(pad),
      secretCode,
      session: toSessionInfo(session),
    });
  });

  // Authenticate via Owner or Collaborator secret code
  router.post('/auth/enter-code', authLimiter, (req, res) => {
    const parsed = enterCodeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please enter a valid secret code.' });
      return;
    }

    const normalized = normalizeSecretCode(parsed.data.secretCode);
    if (normalized.length < 8) {
      res.status(400).json({ error: 'Secret code is too short.' });
      return;
    }

    const codeHash = hashSecretCode(parsed.data.secretCode);
    const match = db.findPadBySecretCodeHash(codeHash);
    if (!match) {
      res.status(401).json({ error: 'Invalid or expired secret code.' });
      return;
    }

    const { pad, role } = match;
    if (role === 'COLLABORATOR' && !pad.collaborationEnabled) {
      res.status(403).json({ error: 'Collaboration is currently disabled for this pad.' });
      return;
    }

    const sessionToken = generateCapabilityToken();
    const persona = generateAnonymousPersona();
    const sessionExpiry = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
    const canEdit = role === 'OWNER' ? true : pad.allowEditing;

    const session = db.createAnonymousSession({
      padId: pad.id,
      sessionTokenHash: hashToken(sessionToken),
      role,
      canEdit,
      displayName: persona.displayName,
      color: persona.color,
      expiresAt: sessionExpiry,
    });

    db.logActivity(pad.id, 'SESSION_AUTHENTICATED', role.toLowerCase(), {});
    setSecureCapabilityCookie(res, SESSION_COOKIE_NAME, sessionToken);

    res.json({
      pad: collab.toSafeMetadata(pad),
      session: toSessionInfo(session),
    });
  });

  router.post('/auth/logout', (req, res) => {
    const cookies = (req.cookies || {}) as Record<string, string>;
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      const session = db.getAnonymousSessionByTokenHash(hashToken(rawSession));
      if (session) {
        const pad = db.getPadById(session.padId);
        if (pad) {
          clearSecureCapabilityCookie(res, ownerCookieName(pad.slug));
          clearSecureCapabilityCookie(res, accessCookieName(pad.slug));
        }
      }
      db.deleteAnonymousSessionByTokenHash(hashToken(rawSession));
    }
    clearSecureCapabilityCookie(res, SESSION_COOKIE_NAME);
    res.json({ loggedOut: true });
  });

  // Update active session persona (name/color)
  router.patch('/session/persona', mutationLimiter, (req, res) => {
    const cookies = (req.cookies || {}) as Record<string, string>;
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (!rawSession) {
      res.status(401).json({ error: 'No active session.' });
      return;
    }
    const session = db.getAnonymousSessionByTokenHash(hashToken(rawSession));
    if (!session) {
      res.status(401).json({ error: 'Session expired.' });
      return;
    }

    const parsed = updatePersonaSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid participant profile settings.' });
      return;
    }

    db.updateAnonymousSessionPersona(session.id, parsed.data);
    const updated = db.getAnonymousSessionByTokenHash(hashToken(rawSession))!;
    res.json({ session: toSessionInfo(updated) });
  });

  // Retrieve pad access & metadata via slug (sharing URL or active session)
  router.get('/pads/:slug', (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'This pad does not exist or has expired.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);

    let sessionInfo: AnonymousSessionInfo | undefined;
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      const s = db.getAnonymousSessionByTokenHash(hashToken(rawSession));
      if (s && s.padId === pad.id) {
        sessionInfo = toSessionInfo(s);
      }
    }

    if (!access.hasAccess) {
      res.json({
        pad: collab.toSafeMetadata(pad),
        locked: access.locked,
        requiresSecretCode: access.requiresSecretCode,
        isOwner: false,
        canEdit: false,
        hasAccess: false,
      });
      return;
    }

    res.json({
      pad: collab.toSafeMetadata(pad),
      locked: false,
      requiresSecretCode: false,
      isOwner: access.isOwner,
      canEdit: access.canEdit,
      hasAccess: true,
      session: sessionInfo,
    });
  });

  // Verify Argon2id password for Password Protected pads
  router.post('/pads/:slug/unlock', authLimiter, async (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'This pad does not exist or has expired.' });
      return;
    }

    if (pad.visibility !== 'PASSWORD_PROTECTED') {
      res.json({ unlocked: true, pad: collab.toSafeMetadata(pad) });
      return;
    }

    if (!pad.linkAccessEnabled || !pad.collaborationEnabled) {
      res.status(403).json({ error: 'Link access is currently disabled for this pad.' });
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
    const grantExpiry = new Date(Date.now() + 1000 * 60 * 60 * 24 * 7).toISOString();
    db.createAccessGrant(pad.id, hashToken(accessToken), 'PASSWORD_GRANT', pad.allowEditing, grantExpiry);

    // Also create a collaborator anonymous session so refreshes stay seamless
    const sessionToken = generateCapabilityToken();
    const persona = generateAnonymousPersona();
    const session = db.createAnonymousSession({
      padId: pad.id,
      sessionTokenHash: hashToken(sessionToken),
      role: 'COLLABORATOR',
      canEdit: pad.allowEditing,
      displayName: persona.displayName,
      color: persona.color,
      expiresAt: grantExpiry,
    });

    db.logActivity(pad.id, 'PAD_UNLOCKED', 'visitor', {});
    setSecureCapabilityCookie(res, accessCookieName(pad.slug), accessToken, 1000 * 60 * 60 * 24 * 7);
    setSecureCapabilityCookie(res, SESSION_COOKIE_NAME, sessionToken, 1000 * 60 * 60 * 24 * 7);

    res.json({
      unlocked: true,
      pad: collab.toSafeMetadata(pad),
      isOwner: false,
      canEdit: pad.allowEditing,
      session: toSessionInfo(session),
    });
  });

  // Update pad settings (Owner only)
  router.patch('/pads/:slug', mutationLimiter, async (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can modify pad settings.' });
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

    // Automatically enable link access when switching to UNLISTED/PUBLIC/PASSWORD_PROTECTED unless explicitly set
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
      res.status(404).json({ error: 'Pad not found.' });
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

  // Regenerate Owner Secret Code (Owner only, invalidates old code)
  router.post('/pads/:slug/regenerate-code', mutationLimiter, (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can regenerate the secret code.' });
      return;
    }

    const newSecretCode = generateSecretCode('OP');
    const newHash = hashSecretCode(newSecretCode);
    const updated = db.updatePadSettings(pad.id, { ownerCodeHash: newHash });
    if (!updated) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const currentSessionHash = cookies[SESSION_COOKIE_NAME]
      ? hashToken(cookies[SESSION_COOKIE_NAME])
      : undefined;
    db.revokeAllOtherSessions(pad.id, currentSessionHash);
    db.logActivity(pad.id, 'SECRET_CODE_REGENERATED', 'owner', {});
    collab.enforcePolicyUpdate(updated);

    res.json({
      secretCode: newSecretCode,
      pad: collab.toSafeMetadata(updated),
    });
  });

  // Generate or revoke separate Collaborator Secret Code (Owner only)
  router.post('/pads/:slug/collaborator-code', mutationLimiter, (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can manage collaborator codes.' });
      return;
    }

    const parsed = collabCodeActionSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid action.' });
      return;
    }

    if (parsed.data.action === 'revoke') {
      const updated = db.updatePadSettings(pad.id, {
        collaboratorCodeHash: null,
        hasCollaboratorCodeUpdate: true,
      })!;
      db.revokeCollaboratorSessions(pad.id);
      db.logActivity(pad.id, 'COLLABORATOR_CODE_REVOKED', 'owner', {});
      collab.enforcePolicyUpdate(updated);
      res.json({ collaboratorCode: null, pad: collab.toSafeMetadata(updated) });
      return;
    }

    const collaboratorCode = generateSecretCode('CO');
    const updated = db.updatePadSettings(pad.id, {
      collaboratorCodeHash: hashSecretCode(collaboratorCode),
      hasCollaboratorCodeUpdate: true,
    })!;
    db.logActivity(pad.id, 'COLLABORATOR_CODE_GENERATED', 'owner', {});
    res.json({ collaboratorCode, pad: collab.toSafeMetadata(updated) });
  });

  // Force save live document updates to DB
  router.post('/pads/:slug/save', mutationLimiter, (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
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
  router.delete('/pads/:slug', mutationLimiter, (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can delete this pad.' });
      return;
    }

    collab.notifyPadDeleted(pad.id);
    db.deletePadById(pad.id);
    clearSecureCapabilityCookie(res, SESSION_COOKIE_NAME);
    clearSecureCapabilityCookie(res, ownerCookieName(pad.slug));
    clearSecureCapabilityCookie(res, accessCookieName(pad.slug));

    res.json({ deleted: true });
  });

  router.get('/pads/:slug/snapshots', (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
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

  router.post('/pads/:slug/snapshots', mutationLimiter, (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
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

  router.post('/pads/:slug/snapshots/:snapshotId/restore', mutationLimiter, (req, res) => {
    const { slug, snapshotId } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can restore previous versions.' });
      return;
    }

    const target = db.getSnapshotById(pad.id, snapshotId);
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

  router.get('/pads/:slug/activity', (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    const cookies = (req.cookies || {}) as Record<string, string>;
    const access = collab.resolveAccess(pad, cookies);
    if (!access.isOwner) {
      res.status(403).json({ error: 'Only the pad owner can inspect pad activity.' });
      return;
    }

    const activities = db.listActivities(pad.id, 30);
    res.json({ activities });
  });

  router.get('/pads/:slug/content', (req, res) => {
    const { slug } = req.params;
    if (!isValidSlug(slug)) {
      res.status(400).json({ error: 'Invalid pad link format.' });
      return;
    }

    const pad = db.getPadBySlug(slug);
    if (!pad) {
      res.status(404).json({ error: 'Pad not found.' });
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
