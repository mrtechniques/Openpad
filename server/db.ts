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
  SessionRole,
} from '../shared/types.ts';
import { generateId } from './security.ts';

export interface PadRecord extends PadMetadata {
  passwordHash: string | null;
  ownerCodeHash: string;
  collaboratorCodeHash: string | null;
}

export interface SnapshotRecord extends PadSnapshotItem {
  yjsState: Uint8Array;
}

export interface AnonymousSessionRecord extends AnonymousSessionInfo {
  sessionTokenHash: string;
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
    if (cols.length > 0 && !cols.some((c) => c.name === 'owner_code_hash')) {
      this.db.exec(`
        DROP TABLE IF EXISTS pad_activities;
        DROP TABLE IF EXISTS pad_access;
        DROP TABLE IF EXISTS pad_snapshots;
        DROP TABLE IF EXISTS pad_yjs_updates;
        DROP TABLE IF EXISTS document_updates;
        DROP TABLE IF EXISTS anonymous_sessions;
        DROP TABLE IF EXISTS pads;
      `);
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS pads (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        editor_mode TEXT NOT NULL CHECK (editor_mode IN ('PLAIN', 'RICH')),
        visibility TEXT NOT NULL CHECK (visibility IN ('PRIVATE', 'UNLISTED', 'PUBLIC', 'PASSWORD_PROTECTED')),
        password_hash TEXT,
        owner_code_hash TEXT NOT NULL UNIQUE,
        collaborator_code_hash TEXT UNIQUE,
        collaboration_enabled INTEGER NOT NULL DEFAULT 1,
        link_access_enabled INTEGER NOT NULL DEFAULT 0,
        allow_editing INTEGER NOT NULL DEFAULT 1,
        auto_save_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        expires_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_pads_slug ON pads(slug);
      CREATE INDEX IF NOT EXISTS idx_pads_owner_code_hash ON pads(owner_code_hash);
      CREATE INDEX IF NOT EXISTS idx_pads_collab_code_hash ON pads(collaborator_code_hash);
      CREATE INDEX IF NOT EXISTS idx_pads_visibility_updated ON pads(visibility, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_pads_expires_at ON pads(expires_at);

      CREATE TABLE IF NOT EXISTS document_updates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pad_id TEXT NOT NULL,
        update_blob BLOB NOT NULL,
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
        access_type TEXT NOT NULL CHECK (access_type IN ('PASSWORD_GRANT', 'COLLABORATOR_CODE', 'OWNER')),
        can_edit INTEGER NOT NULL DEFAULT 1,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pad_access_pad_token ON pad_access(pad_id, token_hash);

      CREATE TABLE IF NOT EXISTS anonymous_sessions (
        id TEXT PRIMARY KEY,
        pad_id TEXT NOT NULL,
        session_token_hash TEXT NOT NULL UNIQUE,
        role TEXT NOT NULL CHECK (role IN ('OWNER', 'COLLABORATOR')),
        can_edit INTEGER NOT NULL DEFAULT 1,
        display_name TEXT NOT NULL,
        color TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (pad_id) REFERENCES pads(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_anonymous_sessions_token ON anonymous_sessions(session_token_hash);
      CREATE INDEX IF NOT EXISTS idx_anonymous_sessions_pad ON anonymous_sessions(pad_id);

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
    return {
      id: String(row.id),
      slug: String(row.slug),
      title: String(row.title),
      editorMode: row.editor_mode as EditorMode,
      visibility: row.visibility as PadVisibility,
      passwordHash: row.password_hash ? String(row.password_hash) : null,
      ownerCodeHash: String(row.owner_code_hash),
      collaboratorCodeHash: row.collaborator_code_hash ? String(row.collaborator_code_hash) : null,
      collaborationEnabled: Boolean(row.collaboration_enabled),
      linkAccessEnabled: Boolean(row.link_access_enabled),
      allowEditing: Boolean(row.allow_editing),
      autoSaveEnabled: Boolean(row.auto_save_enabled),
      hasCollaboratorCode: Boolean(row.collaborator_code_hash),
      hasPassword: Boolean(row.password_hash),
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
    return Number(res.changes || 0);
  }

  createPad(input: {
    id: string;
    slug: string;
    title: string;
    editorMode: EditorMode;
    visibility: PadVisibility;
    ownerCodeHash: string;
    collaboratorCodeHash?: string | null;
    collaborationEnabled?: boolean;
    linkAccessEnabled?: boolean;
    allowEditing?: boolean;
    autoSaveEnabled?: boolean;
    expiresAt: string | null;
    initialYjsState: Uint8Array;
  }): PadRecord {
    const now = new Date().toISOString();
    const collabEnabled = input.collaborationEnabled ?? true;
    const linkEnabled = input.linkAccessEnabled ?? false;
    const allowEdit = input.allowEditing ?? true;
    const autoSave = input.autoSaveEnabled ?? true;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO pads (
             id, slug, title, editor_mode, visibility, password_hash,
             owner_code_hash, collaborator_code_hash,
             collaboration_enabled, link_access_enabled, allow_editing, auto_save_enabled,
             created_at, updated_at, expires_at
           )
           VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id,
          input.slug,
          input.title,
          input.editorMode,
          input.visibility,
          input.ownerCodeHash,
          input.collaboratorCodeHash ?? null,
          collabEnabled ? 1 : 0,
          linkEnabled ? 1 : 0,
          allowEdit ? 1 : 0,
          autoSave ? 1 : 0,
          now,
          now,
          input.expiresAt,
        );

      this.db
        .prepare(`INSERT INTO document_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`)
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

    return this.getPadById(input.id)!;
  }

  getPadBySlug(slug: string): PadRecord | null {
    const row = this.db.prepare(`SELECT * FROM pads WHERE slug = ?`).get(slug) as
      | Record<string, unknown>
      | undefined;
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

  findPadBySecretCodeHash(codeHash: string): { pad: PadRecord; role: SessionRole } | null {
    const ownerRow = this.db
      .prepare(`SELECT * FROM pads WHERE owner_code_hash = ? LIMIT 1`)
      .get(codeHash) as Record<string, unknown> | undefined;

    if (ownerRow) {
      const pad = this.mapPadRow(ownerRow);
      if (pad.expiresAt && pad.expiresAt <= new Date().toISOString()) {
        this.deletePadById(pad.id);
        return null;
      }
      return { pad, role: 'OWNER' };
    }

    const collabRow = this.db
      .prepare(`SELECT * FROM pads WHERE collaborator_code_hash = ? LIMIT 1`)
      .get(codeHash) as Record<string, unknown> | undefined;

    if (collabRow) {
      const pad = this.mapPadRow(collabRow);
      if (pad.expiresAt && pad.expiresAt <= new Date().toISOString()) {
        this.deletePadById(pad.id);
        return null;
      }
      return { pad, role: 'COLLABORATOR' };
    }

    return null;
  }

  updatePadSettings(
    padId: string,
    updates: {
      title?: string;
      editorMode?: EditorMode;
      visibility?: PadVisibility;
      passwordHash?: string | null;
      hasPasswordUpdate?: boolean;
      ownerCodeHash?: string;
      collaboratorCodeHash?: string | null;
      hasCollaboratorCodeUpdate?: boolean;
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
    const nextOwnerCodeHash = updates.ownerCodeHash ?? existing.ownerCodeHash;
    const nextCollabCodeHash = updates.hasCollaboratorCodeUpdate
      ? (updates.collaboratorCodeHash ?? null)
      : existing.collaboratorCodeHash;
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
           owner_code_hash = ?,
           collaborator_code_hash = ?,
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
        nextOwnerCodeHash,
        nextCollabCodeHash,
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

    // Propagate allowEditing to existing collaborator sessions
    if (updates.allowEditing !== undefined) {
      this.db
        .prepare(`UPDATE anonymous_sessions SET can_edit = ? WHERE pad_id = ? AND role = 'COLLABORATOR'`)
        .run(nextAllowEditing ? 1 : 0, padId);
    }

    return this.getPadById(padId);
  }

  deletePadById(padId: string): boolean {
    const res = this.db.prepare(`DELETE FROM pads WHERE id = ?`).run(padId);
    return Number(res.changes || 0) > 0;
  }

  // Anonymous Sessions
  createAnonymousSession(input: {
    padId: string;
    sessionTokenHash: string;
    role: SessionRole;
    canEdit: boolean;
    displayName: string;
    color: string;
    expiresAt: string;
  }): AnonymousSessionRecord {
    const now = new Date().toISOString();
    const id = generateId();
    this.db
      .prepare(
        `INSERT INTO anonymous_sessions (id, pad_id, session_token_hash, role, can_edit, display_name, color, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.padId,
        input.sessionTokenHash,
        input.role,
        input.canEdit ? 1 : 0,
        input.displayName,
        input.color,
        input.expiresAt,
        now,
      );

    return {
      id,
      padId: input.padId,
      sessionTokenHash: input.sessionTokenHash,
      role: input.role,
      canEdit: input.canEdit,
      displayName: input.displayName,
      color: input.color,
      expiresAt: input.expiresAt,
    };
  }

  getAnonymousSessionByTokenHash(sessionTokenHash: string): AnonymousSessionRecord | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(`SELECT * FROM anonymous_sessions WHERE session_token_hash = ? AND expires_at > ? LIMIT 1`)
      .get(sessionTokenHash, now) as Record<string, unknown> | undefined;

    if (!row) return null;
    return {
      id: String(row.id),
      padId: String(row.pad_id),
      sessionTokenHash: String(row.session_token_hash),
      role: row.role as SessionRole,
      canEdit: Boolean(row.can_edit),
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

  deleteAnonymousSessionByTokenHash(sessionTokenHash: string): void {
    this.db.prepare(`DELETE FROM anonymous_sessions WHERE session_token_hash = ?`).run(sessionTokenHash);
  }

  revokeCollaboratorSessions(padId: string): void {
    this.db
      .prepare(`DELETE FROM anonymous_sessions WHERE pad_id = ? AND role = 'COLLABORATOR'`)
      .run(padId);
  }

  revokeAllOtherSessions(padId: string, keepSessionTokenHash?: string): void {
    if (keepSessionTokenHash) {
      this.db
        .prepare(`DELETE FROM anonymous_sessions WHERE pad_id = ? AND session_token_hash != ?`)
        .run(padId, keepSessionTokenHash);
    } else {
      this.db.prepare(`DELETE FROM anonymous_sessions WHERE pad_id = ?`).run(padId);
    }
  }

  // Document Updates (Yjs CRDT persistence)
  appendYjsUpdate(padId: string, updateBlob: Uint8Array): string {
    const now = new Date().toISOString();
    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(`INSERT INTO document_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`)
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
      this.db.prepare(`DELETE FROM document_updates WHERE pad_id = ?`).run(padId);
      this.db
        .prepare(`INSERT INTO document_updates (pad_id, update_blob, created_at) VALUES (?, ?, ?)`)
        .run(padId, mergedState, now);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getYjsUpdates(padId: string): Uint8Array[] {
    const rows = this.db
      .prepare(`SELECT update_blob FROM document_updates WHERE pad_id = ? ORDER BY id ASC`)
      .all(padId) as { update_blob: Uint8Array }[];
    return rows.map((r) => new Uint8Array(r.update_blob));
  }

  // Snapshots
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

  // Pad Access Grants
  createAccessGrant(
    padId: string,
    tokenHash: string,
    accessType: 'PASSWORD_GRANT' | 'COLLABORATOR_CODE' | 'OWNER',
    canEdit: boolean,
    expiresAt: string,
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO pad_access (id, pad_id, token_hash, access_type, can_edit, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(generateId(), padId, tokenHash, accessType, canEdit ? 1 : 0, expiresAt, now);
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
