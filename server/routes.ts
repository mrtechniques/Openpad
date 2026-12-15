import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import * as Y from 'yjs';
import { z } from 'zod';
import type { PadMetadata } from '../shared/types.ts';
import type { CollaborationManager } from './collab.ts';
import type { OpenPadDatabase, PadRecord } from './db.ts';
import {
  accessCookieName,
  clearSecureCapabilityCookie,
  computeExpiresAt,
  csrfProtectionMiddleware,
  generateCapabilityToken,
  generateId,
  generatePadSlug,
  hashPassword,
  hashToken,
  isValidSlug,
  ownerCookieName,
  safeEqualHash,
  setSecureCapabilityCookie,
  verifyPassword,
} from './security.ts';

const createPadSchema = z.object({
  title: z.string().trim().max(120).optional(),
  editorMode: z.enum(['PLAIN', 'RICH']),
  visibility: z.enum(['PUBLIC', 'UNLISTED', 'PASSWORD_PROTECTED']),
  password: z.string().min(4).max(128).optional(),
  expiration: z.enum(['never', '1h', '24h', '7d', '30d']).optional(),
});

const updatePadSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  visibility: z.enum(['PUBLIC', 'UNLISTED', 'PASSWORD_PROTECTED']).optional(),
  password: z.string().min(4).max(128).optional(),
  expiration: z.enum(['never', '1h', '24h', '7d', '30d']).optional(),
});

const unlockPadSchema = z.object({
  password: z.string().min(1).max(128),
});

const createSnapshotSchema = z.object({
  summary: z.string().trim().min(1).max(120).optional(),
});

function toPublicMetadata(pad: PadRecord): PadMetadata {
  return {
    id: pad.id,
    slug: pad.slug,
    title: pad.title,
    editorMode: pad.editorMode,
    visibility: pad.visibility,
    createdAt: pad.createdAt,
    updatedAt: pad.updatedAt,
    expiresAt: pad.expiresAt,
  };
}

export function createApiRouter(db: OpenPadDatabase, collab: CollaborationManager): Router {
  const router = Router();

  const createLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many pads created from this network. Please wait a few minutes.' },
  });

  const unlockLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 15,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many unlock attempts. Please wait before trying again.' },
  });

  const mutationLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 90,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Rate limit exceeded. Please slow down.' },
  });

  router.use(csrfProtectionMiddleware);

  router.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  router.get('/pads/public', (_req, res) => {
    db.purgeExpiredPads();
    const pads = db.listPublicPads(18);
    res.json({ pads });
  });

  router.post('/pads', createLimiter, async (req, res) => {
    const parsed = createPadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid pad configuration.' });
      return;
    }

    const { title, editorMode, visibility, password, expiration } = parsed.data;
    if (visibility === 'PASSWORD_PROTECTED' && (!password || password.length < 4)) {
      res.status(400).json({ error: 'A password of at least 4 characters is required for protected pads.' });
      return;
    }

    let slug = generatePadSlug();
    for (let i = 0; i < 5; i++) {
      if (!db.getPadBySlug(slug)) break;
      slug = generatePadSlug();
    }

    const ownerToken = generateCapabilityToken();
    const ownerTokenHash = hashToken(ownerToken);
    const passwordHash =
      visibility === 'PASSWORD_PROTECTED' && password ? await hashPassword(password) : null;

    const initialDoc = new Y.Doc();
    const initialYjsState = Y.encodeStateAsUpdate(initialDoc);
    initialDoc.destroy();

    const cleanTitle = title && title.length > 0 ? title : 'Untitled Pad';
    const expiresAt = computeExpiresAt(expiration);

    const pad = db.createPad({
      id: generateId(),
      slug,
      title: cleanTitle,
      editorMode,
      visibility,
      passwordHash,
      ownerTokenHash,
      expiresAt,
      initialYjsState,
    });

    setSecureCapabilityCookie(res, ownerCookieName(pad.slug), ownerToken);
    res.status(201).json({
      pad: toPublicMetadata(pad),
      isOwner: true,
      hasAccess: true,
    });
  });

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
    const isOwner = collab.isOwner(pad, cookies);
    const hasAccess = collab.canAccessPad(pad, cookies);

    if (!hasAccess) {
      res.json({
        pad: toPublicMetadata(pad),
        locked: true,
        isOwner: false,
        hasAccess: false,
      });
      return;
    }

    res.json({
      pad: toPublicMetadata(pad),
      locked: false,
      isOwner,
      hasAccess: true,
    });
  });

  router.post('/pads/:slug/unlock', unlockLimiter, async (req, res) => {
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
      res.json({ unlocked: true, pad: toPublicMetadata(pad) });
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
    db.createAccessGrant(pad.id, hashToken(accessToken), 'PASSWORD_GRANT', grantExpiry);
    db.logActivity(pad.id, 'PAD_UNLOCKED', 'visitor', {});

    setSecureCapabilityCookie(res, accessCookieName(pad.slug), accessToken, 1000 * 60 * 60 * 24 * 7);
    res.json({
      unlocked: true,
      pad: toPublicMetadata(pad),
      isOwner: collab.isOwner(pad, (req.cookies || {}) as Record<string, string>),
    });
  });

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
    if (!collab.isOwner(pad, cookies)) {
      res.status(403).json({ error: 'Only the pad creator can change pad settings.' });
      return;
    }

    const parsed = updatePadSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid update fields.' });
      return;
    }

    const { title, visibility, password, expiration } = parsed.data;
    if (visibility === 'PASSWORD_PROTECTED' && !pad.passwordHash && !password) {
      res.status(400).json({ error: 'Please provide a password to enable password protection.' });
      return;
    }

    let passwordHash: string | null | undefined = undefined;
    let hasPasswordUpdate = false;

    if (visibility && visibility !== 'PASSWORD_PROTECTED') {
      passwordHash = null;
      hasPasswordUpdate = true;
    } else if (password) {
      passwordHash = await hashPassword(password);
      hasPasswordUpdate = true;
    }

    const updated = db.updatePadMetadata(pad.id, {
      title,
      visibility,
      passwordHash,
      hasPasswordUpdate,
      expiresAt: expiration !== undefined ? computeExpiresAt(expiration) : undefined,
      hasExpirationUpdate: expiration !== undefined,
    });

    if (!updated) {
      res.status(404).json({ error: 'Pad not found.' });
      return;
    }

    db.logActivity(pad.id, 'PAD_UPDATED', 'owner', {
      titleChanged: title !== undefined,
      visibility: updated.visibility,
      passwordChanged: hasPasswordUpdate,
    });
    collab.broadcastMetadataUpdate(updated);

    res.json({ pad: toPublicMetadata(updated) });
  });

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
    if (!collab.isOwner(pad, cookies)) {
      res.status(403).json({ error: 'Only the pad creator can delete this pad.' });
      return;
    }

    collab.notifyPadDeleted(pad.id);
    db.deletePadById(pad.id);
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
    if (!collab.canAccessPad(pad, cookies)) {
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
    if (!collab.canAccessPad(pad, cookies)) {
      res.status(403).json({ error: 'Access denied.' });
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
    if (!collab.isOwner(pad, cookies)) {
      res.status(403).json({ error: 'Only the pad creator can restore previous versions.' });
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
    if (!collab.isOwner(pad, cookies)) {
      res.status(403).json({ error: 'Only the pad creator can inspect pad activity.' });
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
    if (!collab.canAccessPad(pad, cookies)) {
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

  // Helper check for safeEqualHash export usage in tests
  void safeEqualHash;

  return router;
}
