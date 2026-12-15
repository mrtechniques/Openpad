import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  EditorMode,
  PadActivityItem,
  PadMetadata,
  PadSnapshotItem,
  PadVisibility,
  PublicPadSummary,
} from '../shared/types.ts';
import { generateId } from './security.ts';

export interface PadRecord extends PadMetadata {
  passwordHash: string | null;
  ownerTokenHash: string;
}

export interface SnapshotRecord extends PadSnapshotItem {
  yjsState: Uint8Array;
}

export class OpenPadDatabase {
  private db: DatabaseSync;

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath || process.env.OPENPAD_DB_PATH || path.resolve(process.cwd(), 'data/openpad.db');

    if (resolvedPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }

    this.db = new DatabaseSync(resolvedPath);
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS pads (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        editor_mode TEXT NOT NULL CHECK (editor_mode IN ('PLAIN', 'RICH')),
        visibility TEXT NOT NULL CHECK (visibility IN ('PUBLIC', 'UNLISTED', 'PASSWORD_PROTECTED')),
        password_hash TEXT,
        owner_token_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_pads_slug ON pads(slug);
      CREATE INDEX IF NOT EXISTS idx_pads_visibility_updated ON pads(visibility, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pads_expires_at ON pads(expires_at);

      CREATE TABLE IF NOT EXISTS pad_yjs_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pad_id TEXT NOT NULL,
        update_blob BLOB NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pad_yjs_updates_pad_id ON pad_yjs_updates(pad_id, id);

      CREATE TABLE IF NOT EXISTS pad_snapshots (
        id TEXT PRIMARY KEY,
        pad_id TEXT NOT NULL,
        content_text TEXT NOT NULL,
        content_html TEXT NOT NULL,
        yjs_state BLOB NOT NULL,
        version INTEGER NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE,
        UNIQUE (pad_id, version)
      );

      CREATE INDEX IF NOT EXISTS idx_pad_snapshots_pad_version ON pad_snapshots(pad_id, version DESC);

      CREATE TABLE IF NOT EXISTS pad_access (
        id TEXT PRIMARY KEY,
        pad_id TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        access_type TEXT NOT NULL CHECK (access_type IN ('PASSWORD_GRANT', 'OWNER')),
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pad_access_pad_token ON pad_access(pad_id, token_hash);

      CREATE TABLE IF NOT EXISTS pad_activities (
        id TEXT PRIMARY KEY,
        pad_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        metadata TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pad_activities_pad_created ON pad_activities(pad_id, created_at DESC);
    `);
  }

  close(): void {
    this.db.close();
  }

  purgeExpiredPads(): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(`DELETE FROM pads WHERE expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now);
    return Number(res.changes || 0);
  }

  createPad(input: {
    id: string;
    slug: string;
    title: string;
    editorMode: EditorMode;
    visibility: PadVisibility;
    passwordHash: string | null;
    ownerTokenHash: string;
    expiresAt: string | null;
    initialYjsState: Uint8Array;
  }): PadRecord {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO pads (id, slug, title, editor_mode, visibility, password_hash, owner_token_hash, created_at, updated_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.slug,
          input.title,
          input.editorMode,
          input.visibility,
          input.passwordHash,
          input.ownerTokenHash,
          now,
          now,
          input.expiresAt,
        );

      this.db
        .prepare(
          `INSERT INTO pad_yjs_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`,
        )
        .run(input.id, input.initialYjsState, now);

      this.db
        .prepare(
          `INSERT INTO pad_snapshots (id, pad_id, content_text, content_html, yjs_state, version, summary, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(generateId(), input.id, '', '', input.initialYjsState, 1, 'Initial pad created', now);

      this.db
        .prepare(
          `INSERT INTO pad_activities (id, pad_id, action, actor_id, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          generateId(),
          input.id,
          'PAD_CREATED',
          'owner',
          JSON.stringify({ editorMode: input.editorMode, visibility: input.visibility }),
          now,
        );

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      id: input.id,
      slug: input.slug,
      title: input.title,
      editorMode: input.editorMode,
      visibility: input.visibility,
      passwordHash: input.passwordHash,
      ownerTokenHash: input.ownerTokenHash,
      createdAt: now,
      updatedAt: now,
      expiresAt: input.expiresAt,
    };
  }

  getPadBySlug(slug: string): PadRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, slug, title, editor_mode, visibility, password_hash, owner_token_hash, created_at, updated_at, expires_at
         FROM pads WHERE slug = ?`,
      )
      .get(slug) as Record<string, unknown> | undefined;

    if (!row) return null;
    if (row.expires_at && String(row.expires_at) <= new Date().toISOString()) {
      this.deletePadById(String(row.id));
      return null;
    }

    return {
      id: String(row.id),
      slug: String(row.slug),
      title: String(row.title),
      editorMode: row.editor_mode as EditorMode,
      visibility: row.visibility as PadVisibility,
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      ownerTokenHash: String(row.owner_token_hash),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    };
  }

  getPadById(id: string): PadRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, slug, title, editor_mode, visibility, password_hash, owner_token_hash, created_at, updated_at, expires_at
         FROM pads WHERE id = ?`,
      )
      .get(id) as Record<string, unknown> | undefined;

    if (!row) return null;
    if (row.expires_at && String(row.expires_at) <= new Date().toISOString()) {
      this.deletePadById(String(row.id));
      return null;
    }

    return {
      id: String(row.id),
      slug: String(row.slug),
      title: String(row.title),
      editorMode: row.editor_mode as EditorMode,
      visibility: row.visibility as PadVisibility,
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      ownerTokenHash: String(row.owner_token_hash),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    };
  }

  listPublicPads(limit = 12): PublicPadSummary[] {
    const now = new Date().toISOString();
    const rows = this.db
      .prepare(
        `SELECT p.slug, p.title, p.editor_mode, p.created_at, p.updated_at, p.expires_at,
                COALESCE(
                  (SELECT s.content_text FROM pad_snapshots s WHERE s.pad_id = p.id ORDER BY s.version DESC LIMIT 1),
                  ''
                ) AS latest_text
         FROM pads p
         WHERE p.visibility = 'PUBLIC'
           AND (p.expires_at IS NULL OR p.expires_at > ?)
         ORDER BY p.updated_at DESC
         LIMIT ?`,
      )
      .all(now, limit) as Record<string, unknown>[];

    return rows.map((row) => {
      const rawText = String(row.latest_text || '').replace(/\s+/g, ' ').trim();
      return {
        slug: String(row.slug),
        title: String(row.title),
        editorMode: row.editor_mode as EditorMode,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        expiresAt: row.expires_at ? String(row.expires_at) : null,
        excerpt: rawText.slice(0, 140),
      };
    });
  }

  updatePadMetadata(
    padId: string,
    updates: {
      title?: string;
      visibility?: PadVisibility;
      passwordHash?: string | null;
      expiresAt?: string | null;
      hasPasswordUpdate?: boolean;
      hasExpirationUpdate?: boolean;
    },
  ): PadRecord | null {
    const existing = this.getPadById(padId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextTitle = updates.title !== undefined ? updates.title : existing.title;
    const nextVisibility = updates.visibility !== undefined ? updates.visibility : existing.visibility;
    const nextPasswordHash = updates.hasPasswordUpdate ? (updates.passwordHash ?? null) : existing.passwordHash;
    const nextExpiresAt = updates.hasExpirationUpdate ? (updates.expiresAt ?? null) : existing.expiresAt;

    this.db
      .prepare(
        `UPDATE pads
         SET title = ?, visibility = ?, password_hash = ?, expires_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextTitle, nextVisibility, nextPasswordHash, nextExpiresAt, now, padId);

    if (updates.hasPasswordUpdate || nextVisibility !== 'PASSWORD_PROTECTED') {
      this.db.prepare(`DELETE FROM pad_access WHERE pad_id = ? AND access_type = 'PASSWORD_GRANT'`).run(padId);
    }

    return this.getPadById(padId);
  }

  deletePadById(padId: string): boolean {
    const res = this.db.prepare(`DELETE FROM pads WHERE id = ?`).run(padId);
    return Number(res.changes || 0) > 0;
  }

  appendYjsUpdate(padId: string, updateBlob: Uint8Array): string {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`INSERT INTO pad_yjs_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`)
        .run(padId, updateBlob, now);
      this.db.prepare(`UPDATE pads SET updated_at = ? WHERE id = ?`).run(now, padId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    return now;
  }

  compactYjsUpdates(padId: string, mergedState: Uint8Array): void {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`DELETE FROM pad_yjs_updates WHERE pad_id = ?`).run(padId);
      this.db
        .prepare(`INSERT INTO pad_yjs_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`)
        .run(padId, mergedState, now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getYjsUpdates(padId: string): Uint8Array[] {
    const rows = this.db
      .prepare(`SELECT update_blob FROM pad_yjs_updates WHERE pad_id = ? ORDER BY id ASC`)
      .all(padId) as { update_blob: Uint8Array }[];
    return rows.map((r) => new Uint8Array(r.update_blob));
  }

  getLatestSnapshot(padId: string): SnapshotRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, pad_id, content_text, content_html, yjs_state, version, summary, created_at
         FROM pad_snapshots WHERE pad_id = ? ORDER BY version DESC LIMIT 1`,
      )
      .get(padId) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      padId: String(row.pad_id),
      contentText: String(row.content_text),
      contentHtml: String(row.content_html),
      yjsState: new Uint8Array(row.yjs_state as Uint8Array),
      version: Number(row.version),
      summary: String(row.summary),
      createdAt: String(row.created_at),
    };
  }

  createSnapshot(input: {
    padId: string;
    contentText: string;
    contentHtml: string;
    yjsState: Uint8Array;
    summary: string;
  }): SnapshotRecord {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(`SELECT COALESCE(MAX(version), 0) AS max_ver FROM pad_snapshots WHERE pad_id = ?`)
      .get(input.padId) as { max_ver: number };
    const nextVersion = Number(row.max_ver || 0) + 1;
    const id = generateId();

    this.db
      .prepare(
        `INSERT INTO pad_snapshots (id, pad_id, content_text, content_html, yjs_state, version, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.padId,
        input.contentText,
        input.contentHtml,
        input.yjsState,
        nextVersion,
        input.summary,
        now,
      );

    return {
      id,
      padId: input.padId,
      contentText: input.contentText,
      contentHtml: input.contentHtml,
      yjsState: input.yjsState,
      version: nextVersion,
      summary: input.summary,
      createdAt: now,
    };
  }

  listSnapshots(padId: string, limit = 50): PadSnapshotItem[] {
    const rows = this.db
      .prepare(
        `SELECT id, pad_id, content_text, content_html, version, summary, created_at
         FROM pad_snapshots
         WHERE pad_id = ?
         ORDER BY version DESC
         LIMIT ?`,
      )
      .all(padId, limit) as Record<string, unknown>[];

    return rows.map((row) => ({
      id: String(row.id),
      padId: String(row.pad_id),
      contentText: String(row.content_text),
      contentHtml: String(row.content_html),
      version: Number(row.version),
      summary: String(row.summary),
      createdAt: String(row.created_at),
    }));
  }

  getSnapshotById(padId: string, snapshotId: string): SnapshotRecord | null {
    const row = this.db
      .prepare(
        `SELECT id, pad_id, content_text, content_html, yjs_state, version, summary, created_at
         FROM pad_snapshots WHERE pad_id = ? AND id = ?`,
      )
      .get(padId, snapshotId) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      padId: String(row.pad_id),
      contentText: String(row.content_text),
      contentHtml: String(row.content_html),
      yjsState: new Uint8Array(row.yjs_state as Uint8Array),
      version: Number(row.version),
      summary: String(row.summary),
      createdAt: String(row.created_at),
    };
  }

  createAccessGrant(padId: string, tokenHash: string, accessType: 'PASSWORD_GRANT' | 'OWNER', expiresAt: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pad_access (id, pad_id, token_hash, access_type, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(generateId(), padId, tokenHash, accessType, expiresAt, now);
  }

  hasValidAccessGrant(padId: string, tokenHash: string): boolean {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT id FROM pad_access WHERE pad_id = ? AND token_hash = ? AND expires_at > ? LIMIT 1`,
      )
      .get(padId, tokenHash, now) as { id: string } | undefined;
    return Boolean(row);
  }

  logActivity(padId: string, action: string, actorId: string, metadata: Record<string, unknown> = {}): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pad_activities (id, pad_id, action, actor_id, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(generateId(), padId, action, actorId, JSON.stringify(metadata), now);
  }

  listActivities(padId: string, limit = 30): PadActivityItem[] {
    const rows = this.db
      .prepare(
        `SELECT id, pad_id, action, actor_id, metadata, created_at
         FROM pad_activities
         WHERE pad_id = ?
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(padId, limit) as Record<string, unknown>[];

    return rows.map((row) => {
      let parsed: Record<string, unknown> = {};
      try {
        parsed = JSON.parse(String(row.metadata || '{}'));
      } catch {
        parsed = {};
      }
      return {
        id: String(row.id),
        padId: String(row.pad_id),
        action: String(row.action),
        actorId: String(row.actor_id),
        metadata: parsed,
        createdAt: String(row.created_at),
      };
    });
  }
}
