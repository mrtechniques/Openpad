import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AnonymousSessionInfo,
  EditorMode,
  PadActivityItem,
  PadMetadata,
  PadSnapshotItem,
  PadVisibility,
} from '../shared/types.ts';
import { generateId } from './security.ts';

export interface PadRecord extends PadMetadata {
  passwordHash: string | null;
  ownerTokenHash: string;
  recoveryKeyHash: string | null;
}

export interface SnapshotRecord extends PadSnapshotItem {
  yjsState: Uint8Array;
}

export interface AnonymousSessionRecord extends AnonymousSessionInfo {
  tokenHash: string;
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
    `);

    const cols = this.db.prepare(`PRAGMA table_info(pads)`).all() as Array<{ name: string }>;
    if (cols.length > 0 && !cols.some((c) => c.name === 'canonical_path')) {
      this.db.exec(`
        DROP TABLE IF EXISTS pad_activities;
        DROP TABLE IF EXISTS pad_access;
        DROP TABLE IF EXISTS pad_snapshots;
        DROP TABLE IF EXISTS document_updates;
        DROP TABLE IF EXISTS anonymous_sessions;
        DROP TABLE IF EXISTS pads;
      `);
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pads (
        id TEXT PRIMARY KEY,
        canonical_path TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        editor_mode TEXT NOT NULL CHECK (editor_mode IN ('PLAIN', 'RICH')),
        visibility TEXT NOT NULL CHECK (visibility IN ('PUBLIC', 'UNLISTED', 'PRIVATE', 'PASSWORD_PROTECTED')),
        password_hash TEXT,
        owner_token_hash TEXT NOT NULL,
        recovery_key_hash TEXT,
        collaboration_enabled INTEGER NOT NULL DEFAULT 1,
        link_access_enabled INTEGER NOT NULL DEFAULT 1,
        allow_editing INTEGER NOT NULL DEFAULT 1,
        auto_save_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_pads_canonical_path ON pads(canonical_path);
      CREATE INDEX IF NOT EXISTS idx_pads_visibility_updated ON pads(visibility, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pads_expires_at ON pads(expires_at);

      CREATE TABLE IF NOT EXISTS document_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pad_id TEXT NOT NULL,
        update_data BLOB NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_document_updates_pad_id ON document_updates(pad_id, id);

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
        access_type TEXT NOT NULL CHECK (access_type IN ('PASSWORD_GRANT', 'INVITE_SESSION', 'OWNER_GRANT')),
        permissions TEXT NOT NULL CHECK (permissions IN ('READ', 'EDIT', 'ADMIN')),
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pad_access_pad_token ON pad_access(pad_id, token_hash);

      CREATE TABLE IF NOT EXISTS anonymous_sessions (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        color TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_anonymous_sessions_token ON anonymous_sessions(token_hash);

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

  private mapPadRow(row: Record<string, unknown>): PadRecord {
    const canonicalPath = String(row.canonical_path);
    return {
      id: String(row.id),
      canonicalPath,
      displayPath: canonicalPath === 'root' ? '/' : `/${canonicalPath}`,
      title: String(row.title),
      editorMode: row.editor_mode as EditorMode,
      visibility: row.visibility as PadVisibility,
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      ownerTokenHash: String(row.owner_token_hash),
      recoveryKeyHash: row.recovery_key_hash ? String(row.recovery_key_hash) : null,
      collaborationEnabled: Boolean(row.collaboration_enabled),
      linkAccessEnabled: Boolean(row.link_access_enabled),
      allowEditing: Boolean(row.allow_editing),
      autoSaveEnabled: Boolean(row.auto_save_enabled),
      hasPassword: Boolean(row.password_hash),
      hasOwnerRecoveryKey: Boolean(row.recovery_key_hash),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      expiresAt: row.expires_at ? String(row.expires_at) : null,
    };
  }

  purgeExpiredPads(): number {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(`DELETE FROM pads WHERE expires_at IS NOT NULL AND expires_at <= ?`)
      .run(now);
    this.db.prepare(`DELETE FROM anonymous_sessions WHERE expires_at <= ?`).run(now);
    this.db.prepare(`DELETE FROM pad_access WHERE expires_at <= ?`).run(now);
    return Number(res.changes || 0);
  }

  /**
   * Resolves an existing pad by canonical path OR atomically creates it on first visit.
   * Safe under concurrent first-visit races thanks to UNIQUE(canonical_path) + INSERT OR IGNORE.
   */
  resolveOrCreatePad(input: {
    id: string;
    canonicalPath: string;
    title: string;
    editorMode: EditorMode;
    ownerTokenHash: string;
    initialYjsState: Uint8Array;
  }): { pad: PadRecord; created: boolean } {
    const existing = this.getPadByCanonicalPath(input.canonicalPath);
    if (existing) {
      return { pad: existing, created: false };
    }

    const now = new Date().toISOString();
    let inserted = false;

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const insertRes = this.db
        .prepare(
          `INSERT OR IGNORE INTO pads (
             id, canonical_path, title, editor_mode, visibility, password_hash,
             owner_token_hash, recovery_key_hash,
             collaboration_enabled, link_access_enabled, allow_editing, auto_save_enabled,
             created_at, updated_at, expires_at
           )
           VALUES (?, ?, ?, ?, 'UNLISTED', NULL, ?, NULL, 1, 1, 1, 1, ?, ?, NULL)`,
        )
        .run(
          input.id,
          input.canonicalPath,
          input.title,
          input.editorMode,
          input.ownerTokenHash,
          now,
          now,
        );

      inserted = Number(insertRes.changes || 0) > 0;

      if (inserted) {
        this.db
          .prepare(`INSERT INTO document_updates (pad_id, update_data, created_at) VALUES (?, ?, ?)`)
          .run(input.id, input.initialYjsState, now);

        this.db
          .prepare(
            `INSERT INTO pad_snapshots (id, pad_id, content_text, content_html, yjs_state, version, summary, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(generateId(), input.id, '', '', input.initialYjsState, 1, 'Document initialized', now);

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
            JSON.stringify({ canonicalPath: input.canonicalPath }),
            now,
          );
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const pad = this.getPadByCanonicalPath(input.canonicalPath)!;
    return { pad, created: inserted };
  }

  getPadByCanonicalPath(canonicalPath: string): PadRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM pads WHERE canonical_path = ?`)
      .get(canonicalPath) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (row.expires_at && String(row.expires_at) <= new Date().toISOString()) {
      this.deletePadById(String(row.id));
      return null;
    }
    return this.mapPadRow(row);
  }

  getPadById(id: string): PadRecord | null {
    const row = this.db.prepare(`SELECT * FROM pads WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    if (row.expires_at && String(row.expires_at) <= new Date().toISOString()) {
      this.deletePadById(String(row.id));
      return null;
    }
    return this.mapPadRow(row);
  }

  updatePadSettings(
    padId: string,
    updates: {
      title?: string;
      editorMode?: EditorMode;
      visibility?: PadVisibility;
      passwordHash?: string | null;
      hasPasswordUpdate?: boolean;
      ownerTokenHash?: string;
      recoveryKeyHash?: string | null;
      hasRecoveryKeyUpdate?: boolean;
      collaborationEnabled?: boolean;
      linkAccessEnabled?: boolean;
      allowEditing?: boolean;
      autoSaveEnabled?: boolean;
      expiresAt?: string | null;
      hasExpirationUpdate?: boolean;
    },
  ): PadRecord | null {
    const existing = this.getPadById(padId);
    if (!existing) return null;

    const now = new Date().toISOString();
    const nextTitle = updates.title !== undefined ? updates.title : existing.title;
    const nextMode = updates.editorMode !== undefined ? updates.editorMode : existing.editorMode;
    const nextVisibility = updates.visibility !== undefined ? updates.visibility : existing.visibility;
    const nextPasswordHash = updates.hasPasswordUpdate
      ? (updates.passwordHash ?? null)
      : existing.passwordHash;
    const nextOwnerTokenHash = updates.ownerTokenHash ?? existing.ownerTokenHash;
    const nextRecoveryHash = updates.hasRecoveryKeyUpdate
      ? (updates.recoveryKeyHash ?? null)
      : existing.recoveryKeyHash;
    const nextCollabEnabled =
      updates.collaborationEnabled !== undefined
        ? updates.collaborationEnabled
        : existing.collaborationEnabled;
    const nextLinkEnabled =
      updates.linkAccessEnabled !== undefined
        ? updates.linkAccessEnabled
        : existing.linkAccessEnabled;
    const nextAllowEditing =
      updates.allowEditing !== undefined ? updates.allowEditing : existing.allowEditing;
    const nextAutoSave =
      updates.autoSaveEnabled !== undefined ? updates.autoSaveEnabled : existing.autoSaveEnabled;
    const nextExpiresAt = updates.hasExpirationUpdate
      ? (updates.expiresAt ?? null)
      : existing.expiresAt;

    this.db
      .prepare(
        `UPDATE pads SET
           title = ?,
           editor_mode = ?,
           visibility = ?,
           password_hash = ?,
           owner_token_hash = ?,
           recovery_key_hash = ?,
           collaboration_enabled = ?,
           link_access_enabled = ?,
           allow_editing = ?,
           auto_save_enabled = ?,
           expires_at = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextMode,
        nextVisibility,
        nextPasswordHash,
        nextOwnerTokenHash,
        nextRecoveryHash,
        nextCollabEnabled ? 1 : 0,
        nextLinkEnabled ? 1 : 0,
        nextAllowEditing ? 1 : 0,
        nextAutoSave ? 1 : 0,
        nextExpiresAt,
        now,
        padId,
      );

    if (updates.hasPasswordUpdate || nextVisibility !== 'PASSWORD_PROTECTED') {
      this.db
        .prepare(`DELETE FROM pad_access WHERE pad_id = ? AND access_type = 'PASSWORD_GRANT'`)
        .run(padId);
    }

    return this.getPadById(padId);
  }

  deletePadById(padId: string): boolean {
    const res = this.db.prepare(`DELETE FROM pads WHERE id = ?`).run(padId);
    return Number(res.changes || 0) > 0;
  }

  // Anonymous Sessions
  createAnonymousSession(input: {
    tokenHash: string;
    displayName: string;
    color: string;
    expiresAt: string;
  }): AnonymousSessionRecord {
    const now = new Date().toISOString();
    const id = generateId();
    this.db
      .prepare(
        `INSERT INTO anonymous_sessions (id, token_hash, display_name, color, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, input.tokenHash, input.displayName, input.color, now, input.expiresAt);

    return {
      id,
      tokenHash: input.tokenHash,
      role: 'COLLABORATOR',
      displayName: input.displayName,
      color: input.color,
      expiresAt: input.expiresAt,
    };
  }

  getAnonymousSessionByTokenHash(tokenHash: string): AnonymousSessionRecord | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(`SELECT * FROM anonymous_sessions WHERE token_hash = ? AND expires_at > ? LIMIT 1`)
      .get(tokenHash, now) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      tokenHash: String(row.token_hash),
      role: 'COLLABORATOR',
      displayName: String(row.display_name),
      color: String(row.color),
      expiresAt: String(row.expires_at),
    };
  }

  updateAnonymousSessionPersona(
    sessionId: string,
    updates: { displayName?: string; color?: string },
  ): void {
    if (updates.displayName !== undefined) {
      this.db
        .prepare(`UPDATE anonymous_sessions SET display_name = ? WHERE id = ?`)
        .run(updates.displayName, sessionId);
    }
    if (updates.color !== undefined) {
      this.db
        .prepare(`UPDATE anonymous_sessions SET color = ? WHERE id = ?`)
        .run(updates.color, sessionId);
    }
  }

  deleteAnonymousSessionByTokenHash(tokenHash: string): void {
    this.db.prepare(`DELETE FROM anonymous_sessions WHERE token_hash = ?`).run(tokenHash);
  }

  // Document Updates (Yjs CRDT persistence)
  appendYjsUpdate(padId: string, updateData: Uint8Array): string {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`INSERT INTO document_updates (pad_id, update_data, created_at) VALUES (?, ?, ?)`)
        .run(padId, updateData, now);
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
      this.db.prepare(`DELETE FROM document_updates WHERE pad_id = ?`).run(padId);
      this.db
        .prepare(`INSERT INTO document_updates (pad_id, update_data, created_at) VALUES (?, ?, ?)`)
        .run(padId, mergedState, now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getYjsUpdates(padId: string): Uint8Array[] {
    const rows = this.db
      .prepare(`SELECT update_data FROM document_updates WHERE pad_id = ? ORDER BY id ASC`)
      .all(padId) as { update_data: Uint8Array }[];
    return rows.map((r) => new Uint8Array(r.update_data));
  }

  // Snapshots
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

  // Pad Access Grants
  createAccessGrant(
    padId: string,
    tokenHash: string,
    accessType: 'PASSWORD_GRANT' | 'INVITE_SESSION' | 'OWNER_GRANT',
    permissions: 'READ' | 'EDIT' | 'ADMIN',
    expiresAt: string,
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pad_access (id, pad_id, token_hash, access_type, permissions, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(generateId(), padId, tokenHash, accessType, permissions, expiresAt, now);
  }

  getAccessGrant(
    padId: string,
    tokenHash: string,
  ): { accessType: string; permissions: 'READ' | 'EDIT' | 'ADMIN' } | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        `SELECT access_type, permissions FROM pad_access WHERE pad_id = ? AND token_hash = ? AND expires_at > ? LIMIT 1`,
      )
      .get(padId, tokenHash, now) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      accessType: String(row.access_type),
      permissions: String(row.permissions) as 'READ' | 'EDIT' | 'ADMIN',
    };
  }

  revokeInviteAccessGrants(padId: string): void {
    this.db
      .prepare(`DELETE FROM pad_access WHERE pad_id = ? AND access_type = 'INVITE_SESSION'`)
      .run(padId);
  }

  // Activity Log
  logActivity(
    padId: string,
    action: string,
    actorId: string,
    metadata: Record<string, unknown> = {},
  ): void {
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
