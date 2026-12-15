import crypto from 'node:crypto';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { parseCanonicalPath } from '../shared/path.ts';
import type { EditorMode, PadMetadata, SessionRole } from '../shared/types.ts';
import type { OpenPadDatabase, PadRecord, SnapshotRecord } from './db.ts';
import {
  accessCookieName,
  hashToken,
  ownerCookieName,
  parseCookieHeader,
  safeEqualHash,
  sanitizeRichHtml,
} from './security.ts';

const SYNC_FLUSH_DELAY_MS = 450;
const AUTO_SNAPSHOT_INTERVAL_MS = 20_000;
const ROOM_IDLE_EVICT_MS = 10_000;

export interface ResolvedPadAccess {
  hasAccess: boolean;
  locked: boolean;
  requiresOwnerAuth: boolean;
  isOwner: boolean;
  canEdit: boolean;
  role: SessionRole;
  accessMethod: 'OWNER_COOKIE' | 'ACCESS_GRANT' | 'LINK' | 'NONE';
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeLinkHref(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed, 'https://openpad.local');
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

function xmlTextToHtmlAndText(xmlText: Y.XmlText): { html: string; text: string } {
  const delta = xmlText.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>;
  let html = '';
  let text = '';

  for (const op of delta) {
    if (typeof op.insert !== 'string') continue;
    text += op.insert;
    let chunk = escapeHtml(op.insert);
    const attrs = op.attributes || {};
    if (attrs.code) chunk = `<code>${chunk}</code>`;
    if (attrs.bold) chunk = `<strong>${chunk}</strong>`;
    if (attrs.italic) chunk = `<em>${chunk}</em>`;
    if (attrs.underline) chunk = `<u>${chunk}</u>`;
    if (attrs.strike) chunk = `<s>${chunk}</s>`;
    if (attrs.link && typeof attrs.link === 'object') {
      const safeHref = isSafeLinkHref((attrs.link as Record<string, unknown>).href);
      if (safeHref) {
        chunk = `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer nofollow">${chunk}</a>`;
      }
    }
    html += chunk;
  }

  return { html, text };
}

function xmlNodeToHtmlAndText(node: Y.XmlElement | Y.XmlText): { html: string; text: string } {
  if (node instanceof Y.XmlText) {
    return xmlTextToHtmlAndText(node);
  }

  const children = node.toArray().map((child) => xmlNodeToHtmlAndText(child as Y.XmlElement | Y.XmlText));
  const innerHtml = children.map((c) => c.html).join('');
  const innerText = children.map((c) => c.text).join('');

  switch (node.nodeName) {
    case 'paragraph':
      return { html: `<p>${innerHtml || '<br />'}</p>`, text: `${innerText}\n` };
    case 'heading': {
      const levelRaw = Number(node.getAttribute('level') || 1);
      const level = Math.min(3, Math.max(1, Number.isFinite(levelRaw) ? levelRaw : 1));
      return { html: `<h${level}>${innerHtml}</h${level}>`, text: `${innerText}\n` };
    }
    case 'bulletList':
      return { html: `<ul>${innerHtml}</ul>`, text: innerText };
    case 'orderedList':
      return { html: `<ol>${innerHtml}</ol>`, text: innerText };
    case 'listItem':
      return { html: `<li>${innerHtml}</li>`, text: `• ${innerText.trimEnd()}\n` };
    case 'blockquote':
      return { html: `<blockquote>${innerHtml}</blockquote>`, text: `> ${innerText}` };
    case 'codeBlock':
      return { html: `<pre><code>${innerHtml}</code></pre>`, text: `${innerText}\n` };
    case 'hardBreak':
      return { html: '<br />', text: '\n' };
    case 'horizontalRule':
      return { html: '<hr />', text: '---\n' };
    default:
      return { html: innerHtml, text: innerText };
  }
}

export function extractDocContent(doc: Y.Doc, editorMode: EditorMode): { text: string; html: string } {
  if (editorMode === 'PLAIN') {
    const plain = doc.getText('plain').toString();
    return { text: plain, html: '' };
  }

  const fragment = doc.getXmlFragment('prosemirror');
  const parts = fragment.toArray().map((child) => xmlNodeToHtmlAndText(child as Y.XmlElement | Y.XmlText));
  const rawHtml = parts.map((p) => p.html).join('');
  const rawText = parts.map((p) => p.text).join('').trimEnd();
  return {
    text: rawText,
    html: sanitizeRichHtml(rawHtml),
  };
}

function cloneXmlNode(src: Y.XmlElement | Y.XmlText): Y.XmlElement | Y.XmlText {
  if (src instanceof Y.XmlText) {
    const xt = new Y.XmlText();
    const delta = src.toDelta() as Array<{ insert: unknown; attributes?: Record<string, unknown> }>;
    let offset = 0;
    for (const op of delta) {
      if (typeof op.insert === 'string' && op.insert.length > 0) {
        xt.insert(offset, op.insert, op.attributes);
        offset += op.insert.length;
      }
    }
    return xt;
  }

  const el = new Y.XmlElement(src.nodeName);
  const attrs = src.getAttributes();
  for (const [k, v] of Object.entries(attrs)) {
    if (v !== undefined) {
      el.setAttribute(k, v);
    }
  }
  const clonedChildren = src.toArray().map((child) => cloneXmlNode(child as Y.XmlElement | Y.XmlText));
  if (clonedChildren.length > 0) {
    el.insert(0, clonedChildren);
  }
  return el;
}

interface SocketPeerMeta {
  socket: Socket;
  isOwner: boolean;
  canEdit: boolean;
  accessMethod: ResolvedPadAccess['accessMethod'];
  awarenessClientIds: Set<number>;
}

interface ActiveRoom {
  padId: string;
  canonicalPath: string;
  editorMode: EditorMode;
  autoSaveEnabled: boolean;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  sockets: Map<string, SocketPeerMeta>;
  pendingUpdates: Uint8Array[];
  flushTimer: NodeJS.Timeout | null;
  snapshotTimer: NodeJS.Timeout | null;
  evictTimer: NodeJS.Timeout | null;
  lastSnapshotDigest: string;
  lastSnapshotAt: number;
  destroyed: boolean;
}

export class CollaborationManager {
  private rooms = new Map<string, ActiveRoom>();
  private io: SocketIOServer | null = null;

  constructor(private db: OpenPadDatabase) {}

  attachSocketServer(io: SocketIOServer): void {
    this.io = io;

    io.on('connection', (socket: Socket) => {
      let joinedPadId: string | null = null;

      socket.on('pad:join', (payload: unknown, ack?: (resp: Record<string, unknown>) => void) => {
        try {
          const rawPath =
            payload && typeof payload === 'object'
              ? 'path' in payload
                ? String((payload as { path: unknown }).path)
                : 'canonicalPath' in payload
                  ? String((payload as { canonicalPath: unknown }).canonicalPath)
                  : '/'
              : '/';

          const parsed = parseCanonicalPath(rawPath);
          if (!parsed.ok) {
            ack?.({ ok: false, error: parsed.error });
            return;
          }

          const pad = this.db.getPadByCanonicalPath(parsed.canonicalPath);
          if (!pad) {
            ack?.({ ok: false, error: 'Document not found or expired.' });
            return;
          }

          const cookies = parseCookieHeader(socket.handshake.headers.cookie);
          const access = this.resolveAccess(pad, cookies);
          if (!access.hasAccess) {
            ack?.({
              ok: false,
              error: access.locked
                ? 'Password required to access this document.'
                : 'Access denied. This document is private or link sharing is disabled.',
            });
            return;
          }

          if (joinedPadId && joinedPadId !== pad.id) {
            this.removeSocketFromRoom(joinedPadId, socket);
          }

          const room = this.getOrCreateRoom(pad);
          joinedPadId = pad.id;
          socket.join(this.socketRoomName(pad.id));

          room.sockets.set(socket.id, {
            socket,
            isOwner: access.isOwner,
            canEdit: access.canEdit,
            accessMethod: access.accessMethod,
            awarenessClientIds: new Set<number>(),
          });

          if (room.evictTimer) {
            clearTimeout(room.evictTimer);
            room.evictTimer = null;
          }

          const encoder = encoding.createEncoder();
          syncProtocol.writeSyncStep1(encoder, room.doc);
          socket.emit('yjs:sync', Buffer.from(encoding.toUint8Array(encoder)));

          const awarenessStates = room.awareness.getStates();
          if (awarenessStates.size > 0) {
            const awarenessUpdate = awarenessProtocol.encodeAwarenessUpdate(
              room.awareness,
              Array.from(awarenessStates.keys()),
            );
            socket.emit('yjs:awareness', Buffer.from(awarenessUpdate));
          }

          ack?.({
            ok: true,
            pad: this.toSafeMetadata(pad),
            isOwner: access.isOwner,
            canEdit: access.canEdit,
            connectedUsers: room.sockets.size,
          });
        } catch (err) {
          console.error('pad:join error:', err);
          ack?.({ ok: false, error: 'Failed to join collaborative session.' });
        }
      });

      socket.on('yjs:sync', (rawMessage: unknown) => {
        if (!joinedPadId) return;
        const room = this.rooms.get(joinedPadId);
        if (!room || room.destroyed) return;

        const peer = room.sockets.get(socket.id);
        if (!peer) return;

        try {
          const bytes = this.toUint8Array(rawMessage);
          if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 1_000_000) return;

          const peekDecoder = decoding.createDecoder(bytes);
          const messageType = decoding.readVarUint(peekDecoder);

          if (
            (messageType === syncProtocol.messageYjsSyncStep2 ||
              messageType === syncProtocol.messageYjsUpdate) &&
            !peer.canEdit
          ) {
            socket.emit('pad:permission-denied', {
              error: 'Read-only access: editing is disabled for this document.',
            });
            return;
          }

          const decoder = decoding.createDecoder(bytes);
          const encoder = encoding.createEncoder();
          syncProtocol.readSyncMessage(decoder, encoder, room.doc, socket.id);

          if (encoding.length(encoder) > 0) {
            socket.emit('yjs:sync', Buffer.from(encoding.toUint8Array(encoder)));
          }
        } catch (err) {
          console.error('yjs:sync decode error:', err);
        }
      });

      socket.on('yjs:awareness', (rawUpdate: unknown) => {
        if (!joinedPadId) return;
        const room = this.rooms.get(joinedPadId);
        if (!room || room.destroyed) return;

        try {
          const bytes = this.toUint8Array(rawUpdate);
          if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 64_000) return;
          awarenessProtocol.applyAwarenessUpdate(room.awareness, bytes, socket.id);
        } catch (err) {
          console.error('yjs:awareness error:', err);
        }
      });

      socket.on('pad:leave', () => {
        if (joinedPadId) {
          this.removeSocketFromRoom(joinedPadId, socket);
          joinedPadId = null;
        }
      });

      socket.on('disconnect', () => {
        if (joinedPadId) {
          this.removeSocketFromRoom(joinedPadId, socket);
          joinedPadId = null;
        }
      });
    });
  }

  private socketRoomName(padId: string): string {
    return `pad:${padId}`;
  }

  toSafeMetadata(pad: PadRecord): PadMetadata {
    return {
      id: pad.id,
      canonicalPath: pad.canonicalPath,
      displayPath: pad.displayPath,
      title: pad.title,
      editorMode: pad.editorMode,
      visibility: pad.visibility,
      collaborationEnabled: pad.collaborationEnabled,
      linkAccessEnabled: pad.linkAccessEnabled,
      allowEditing: pad.allowEditing,
      autoSaveEnabled: pad.autoSaveEnabled,
      hasPassword: pad.hasPassword,
      hasOwnerRecoveryKey: pad.hasOwnerRecoveryKey,
      createdAt: pad.createdAt,
      updatedAt: pad.updatedAt,
      expiresAt: pad.expiresAt,
    };
  }

  private toUint8Array(raw: unknown): Uint8Array | null {
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (Buffer.isBuffer(raw)) return new Uint8Array(raw);
    if (Array.isArray(raw)) return new Uint8Array(raw);
    return null;
  }

  resolveAccess(pad: PadRecord, cookies: Record<string, string>): ResolvedPadAccess {
    // 1. Owner capability cookie (HttpOnly, stored as SHA-256 hash in pads.owner_token_hash)
    const ownerToken = cookies[ownerCookieName(pad.id)];
    if (ownerToken && safeEqualHash(hashToken(ownerToken), pad.ownerTokenHash)) {
      return {
        hasAccess: true,
        locked: false,
        requiresOwnerAuth: false,
        isOwner: true,
        canEdit: true,
        role: 'OWNER',
        accessMethod: 'OWNER_COOKIE',
      };
    }

    // 2. Explicit pad access grant cookie (INVITE_SESSION, OWNER_GRANT, or PASSWORD_GRANT)
    const accessToken = cookies[accessCookieName(pad.id)];
    if (accessToken) {
      const grant = this.db.getAccessGrant(pad.id, hashToken(accessToken));
      if (grant) {
        if (grant.accessType === 'OWNER_GRANT') {
          return {
            hasAccess: true,
            locked: false,
            requiresOwnerAuth: false,
            isOwner: true,
            canEdit: true,
            role: 'OWNER',
            accessMethod: 'ACCESS_GRANT',
          };
        }

        if (grant.accessType === 'INVITE_SESSION') {
          if (!pad.collaborationEnabled) {
            return {
              hasAccess: false,
              locked: false,
              requiresOwnerAuth: true,
              isOwner: false,
              canEdit: false,
              role: 'COLLABORATOR',
              accessMethod: 'NONE',
            };
          }
          const grantAllowsEdit = grant.permissions === 'EDIT' || grant.permissions === 'ADMIN';
          return {
            hasAccess: true,
            locked: false,
            requiresOwnerAuth: false,
            isOwner: false,
            canEdit: pad.allowEditing && grantAllowsEdit,
            role: 'COLLABORATOR',
            accessMethod: 'ACCESS_GRANT',
          };
        }

        if (
          grant.accessType === 'PASSWORD_GRANT' &&
          pad.visibility === 'PASSWORD_PROTECTED' &&
          pad.linkAccessEnabled &&
          pad.collaborationEnabled
        ) {
          return {
            hasAccess: true,
            locked: false,
            requiresOwnerAuth: false,
            isOwner: false,
            canEdit: pad.allowEditing,
            role: 'COLLABORATOR',
            accessMethod: 'ACCESS_GRANT',
          };
        }
      }
    }

    // 3. Private pads are strictly restricted to owner + explicit invite sessions
    if (pad.visibility === 'PRIVATE') {
      return {
        hasAccess: false,
        locked: false,
        requiresOwnerAuth: true,
        isOwner: false,
        canEdit: false,
        role: 'COLLABORATOR',
        accessMethod: 'NONE',
      };
    }

    // 4. Link-based access and live collaboration toggles
    if (!pad.linkAccessEnabled || !pad.collaborationEnabled) {
      return {
        hasAccess: false,
        locked: false,
        requiresOwnerAuth: true,
        isOwner: false,
        canEdit: false,
        role: 'COLLABORATOR',
        accessMethod: 'NONE',
      };
    }

    // 5. Password-protected pad requires Argon2id verification first
    if (pad.visibility === 'PASSWORD_PROTECTED') {
      return {
        hasAccess: false,
        locked: true,
        requiresOwnerAuth: false,
        isOwner: false,
        canEdit: false,
        role: 'COLLABORATOR',
        accessMethod: 'NONE',
      };
    }

    // 6. UNLISTED (default for URL-based pads) or PUBLIC
    return {
      hasAccess: true,
      locked: false,
      requiresOwnerAuth: false,
      isOwner: false,
      canEdit: pad.allowEditing,
      role: 'COLLABORATOR',
      accessMethod: 'LINK',
    };
  }

  getOrCreateRoom(pad: PadRecord): ActiveRoom {
    const existing = this.rooms.get(pad.id);
    if (existing && !existing.destroyed) {
      existing.editorMode = pad.editorMode;
      existing.autoSaveEnabled = pad.autoSaveEnabled;
      return existing;
    }

    const doc = new Y.Doc();
    const updates = this.db.getYjsUpdates(pad.id);
    doc.transact(() => {
      for (const update of updates) {
        if (update.byteLength > 0) {
          Y.applyUpdate(doc, update, 'db-load');
        }
      }
    }, 'db-load');

    const awareness = new awarenessProtocol.Awareness(doc);
    const initialContent = extractDocContent(doc, pad.editorMode);
    const initialDigest = this.digestContent(initialContent.text, initialContent.html);

    const room: ActiveRoom = {
      padId: pad.id,
      canonicalPath: pad.canonicalPath,
      editorMode: pad.editorMode,
      autoSaveEnabled: pad.autoSaveEnabled,
      doc,
      awareness,
      sockets: new Map<string, SocketPeerMeta>(),
      pendingUpdates: [],
      flushTimer: null,
      snapshotTimer: null,
      evictTimer: null,
      lastSnapshotDigest: initialDigest,
      lastSnapshotAt: Date.now(),
      destroyed: false,
    };

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'db-load' || room.destroyed) return;

      if (this.io) {
        const encoder = encoding.createEncoder();
        syncProtocol.writeUpdate(encoder, update);
        const encoded = Buffer.from(encoding.toUint8Array(encoder));
        const roomChannel = this.socketRoomName(room.padId);

        if (typeof origin === 'string' && room.sockets.has(origin)) {
          this.io.to(roomChannel).except(origin).emit('yjs:sync', encoded);
        } else {
          this.io.to(roomChannel).emit('yjs:sync', encoded);
        }
      }

      room.pendingUpdates.push(update);
      if (room.autoSaveEnabled) {
        if (this.io) {
          this.io.to(this.socketRoomName(room.padId)).emit('pad:save-status', { status: 'saving' });
        }
        this.scheduleFlush(room);
        this.scheduleSnapshot(room);
      }
    });

    awareness.on(
      'update',
      (
        changes: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (room.destroyed) return;
        const changedClients = changes.added.concat(changes.updated, changes.removed);
        if (changedClients.length === 0) return;

        if (typeof origin === 'string' && room.sockets.has(origin)) {
          const tracked = room.sockets.get(origin)!.awarenessClientIds;
          for (const id of changes.added) tracked.add(id);
          for (const id of changes.updated) tracked.add(id);
          for (const id of changes.removed) tracked.delete(id);
        }

        if (this.io) {
          const encoded = Buffer.from(
            awarenessProtocol.encodeAwarenessUpdate(room.awareness, changedClients),
          );
          const roomChannel = this.socketRoomName(room.padId);
          if (typeof origin === 'string' && room.sockets.has(origin)) {
            this.io.to(roomChannel).except(origin).emit('yjs:awareness', encoded);
          } else {
            this.io.to(roomChannel).emit('yjs:awareness', encoded);
          }
        }
      },
    );

    this.rooms.set(pad.id, room);
    return room;
  }

  private digestContent(text: string, html: string): string {
    return crypto.createHash('sha256').update(`${text}\n---\n${html}`, 'utf8').digest('hex');
  }

  private scheduleFlush(room: ActiveRoom): void {
    if (room.flushTimer) clearTimeout(room.flushTimer);
    room.flushTimer = setTimeout(() => {
      room.flushTimer = null;
      this.flushRoomUpdates(room);
    }, SYNC_FLUSH_DELAY_MS);
  }

  private scheduleSnapshot(room: ActiveRoom): void {
    if (room.snapshotTimer) return;
    room.snapshotTimer = setTimeout(() => {
      room.snapshotTimer = null;
      this.createAutoSnapshotIfChanged(room, 'Auto-saved snapshot');
    }, AUTO_SNAPSHOT_INTERVAL_MS);
  }

  flushRoomUpdates(room: ActiveRoom): void {
    if (room.pendingUpdates.length === 0) return;
    const merged = Y.mergeUpdates(room.pendingUpdates);
    room.pendingUpdates = [];

    try {
      const updatedAt = this.db.appendYjsUpdate(room.padId, merged);
      const storedCount = this.db.getYjsUpdates(room.padId).length;
      if (storedCount > 40) {
        const fullState = Y.encodeStateAsUpdate(room.doc);
        this.db.compactYjsUpdates(room.padId, fullState);
      }

      if (this.io) {
        this.io.to(this.socketRoomName(room.padId)).emit('pad:save-status', {
          status: 'saved',
          updatedAt,
        });
      }
    } catch (err) {
      console.error('Failed to flush Yjs updates:', err);
    }
  }

  forceSavePad(pad: PadRecord): string {
    const room = this.getOrCreateRoom(pad);
    this.flushRoomUpdates(room);
    this.createAutoSnapshotIfChanged(room, 'Manual save');
    return new Date().toISOString();
  }

  createAutoSnapshotIfChanged(room: ActiveRoom, summary: string): SnapshotRecord | null {
    const content = extractDocContent(room.doc, room.editorMode);
    const digest = this.digestContent(content.text, content.html);
    if (digest === room.lastSnapshotDigest) {
      return null;
    }

    this.flushRoomUpdates(room);
    const fullState = Y.encodeStateAsUpdate(room.doc);
    const snap = this.db.createSnapshot({
      padId: room.padId,
      contentText: content.text,
      contentHtml: content.html,
      yjsState: fullState,
      summary,
    });
    room.lastSnapshotDigest = digest;
    room.lastSnapshotAt = Date.now();
    return snap;
  }

  createManualSnapshot(pad: PadRecord, summary = 'Manual checkpoint'): SnapshotRecord {
    const room = this.getOrCreateRoom(pad);
    this.flushRoomUpdates(room);
    const content = extractDocContent(room.doc, pad.editorMode);
    const fullState = Y.encodeStateAsUpdate(room.doc);
    const snap = this.db.createSnapshot({
      padId: pad.id,
      contentText: content.text,
      contentHtml: content.html,
      yjsState: fullState,
      summary,
    });
    room.lastSnapshotDigest = this.digestContent(content.text, content.html);
    room.lastSnapshotAt = Date.now();
    this.db.logActivity(pad.id, 'SNAPSHOT_CREATED', 'collaborator', {
      version: snap.version,
      summary,
    });
    return snap;
  }

  getLatestPadContent(pad: PadRecord): { text: string; html: string } {
    const room = this.getOrCreateRoom(pad);
    const content = extractDocContent(room.doc, pad.editorMode);
    if (room.sockets.size === 0 && !room.evictTimer) {
      this.scheduleEvictIfIdle(room);
    }
    return content;
  }

  migrateEditorMode(pad: PadRecord, prevMode: EditorMode, nextMode: EditorMode): void {
    if (prevMode === nextMode) return;
    const room = this.getOrCreateRoom(pad);
    this.flushRoomUpdates(room);

    if (prevMode === 'PLAIN' && nextMode === 'RICH') {
      const plainText = room.doc.getText('plain').toString();
      const lines = plainText.split('\n');
      room.doc.transact(() => {
        const frag = room.doc.getXmlFragment('prosemirror');
        if (frag.length > 0) frag.delete(0, frag.length);
        const nodes = lines.map((line) => {
          const p = new Y.XmlElement('paragraph');
          if (line.length > 0) {
            const xt = new Y.XmlText();
            xt.insert(0, line);
            p.insert(0, [xt]);
          }
          return p;
        });
        if (nodes.length > 0) {
          frag.insert(0, nodes);
        }
      }, 'mode-switch');
    } else if (prevMode === 'RICH' && nextMode === 'PLAIN') {
      const richContent = extractDocContent(room.doc, 'RICH');
      room.doc.transact(() => {
        const yText = room.doc.getText('plain');
        if (yText.length > 0) yText.delete(0, yText.length);
        if (richContent.text.length > 0) yText.insert(0, richContent.text);
      }, 'mode-switch');
    }

    room.editorMode = nextMode;
    this.flushRoomUpdates(room);
    this.createAutoSnapshotIfChanged(
      room,
      `Switched to ${nextMode === 'PLAIN' ? 'Plain Text' : 'Rich Text'}`,
    );
  }

  restoreSnapshot(pad: PadRecord, snapshot: SnapshotRecord): SnapshotRecord {
    const room = this.getOrCreateRoom(pad);
    this.flushRoomUpdates(room);

    this.createAutoSnapshotIfChanged(room, `Before restoring v${snapshot.version}`);

    if (pad.editorMode === 'PLAIN') {
      room.doc.transact(() => {
        const yText = room.doc.getText('plain');
        if (yText.length > 0) {
          yText.delete(0, yText.length);
        }
        if (snapshot.contentText.length > 0) {
          yText.insert(0, snapshot.contentText);
        }
      }, 'restore');
    } else {
      const snapDoc = new Y.Doc();
      if (snapshot.yjsState.byteLength > 0) {
        Y.applyUpdate(snapDoc, snapshot.yjsState);
      }
      const snapFrag = snapDoc.getXmlFragment('prosemirror');
      const clonedNodes = snapFrag
        .toArray()
        .map((n) => cloneXmlNode(n as Y.XmlElement | Y.XmlText));

      room.doc.transact(() => {
        const liveFrag = room.doc.getXmlFragment('prosemirror');
        if (liveFrag.length > 0) {
          liveFrag.delete(0, liveFrag.length);
        }
        if (clonedNodes.length > 0) {
          liveFrag.insert(0, clonedNodes);
        }
      }, 'restore');
      snapDoc.destroy();
    }

    this.flushRoomUpdates(room);

    const restoredContent = extractDocContent(room.doc, pad.editorMode);
    const fullState = Y.encodeStateAsUpdate(room.doc);
    const newSnapshot = this.db.createSnapshot({
      padId: pad.id,
      contentText: restoredContent.text,
      contentHtml: restoredContent.html,
      yjsState: fullState,
      summary: `Restored from v${snapshot.version}`,
    });
    room.lastSnapshotDigest = this.digestContent(restoredContent.text, restoredContent.html);
    room.lastSnapshotAt = Date.now();
    this.db.logActivity(pad.id, 'SNAPSHOT_RESTORED', 'owner', {
      restoredFromVersion: snapshot.version,
      newVersion: newSnapshot.version,
    });

    if (this.io) {
      this.io.to(this.socketRoomName(pad.id)).emit('pad:restored', {
        version: newSnapshot.version,
        restoredFromVersion: snapshot.version,
      });
    }

    return newSnapshot;
  }

  enforcePolicyUpdate(pad: PadRecord): void {
    const room = this.rooms.get(pad.id);
    if (room) {
      room.editorMode = pad.editorMode;
      room.autoSaveEnabled = pad.autoSaveEnabled;

      for (const [socketId, peer] of Array.from(room.sockets.entries())) {
        if (peer.isOwner) continue;

        const cookies = parseCookieHeader(peer.socket.handshake.headers.cookie);
        const access = this.resolveAccess(pad, cookies);
        if (!access.hasAccess) {
          peer.socket.emit('pad:access-revoked', {
            error: 'Access to this document was restricted by the owner.',
          });
          this.removeSocketFromRoom(pad.id, peer.socket);
          peer.socket.disconnect(true);
          continue;
        }

        peer.canEdit = access.canEdit;
        room.sockets.set(socketId, peer);
      }
    }

    if (this.io) {
      this.io.to(this.socketRoomName(pad.id)).emit('pad:metadata-updated', this.toSafeMetadata(pad));
    }
  }

  notifyPadDeleted(padId: string): void {
    const room = this.rooms.get(padId);
    if (this.io) {
      this.io.to(this.socketRoomName(padId)).emit('pad:deleted');
    }
    if (room) {
      this.destroyRoom(room, false);
    }
  }

  private removeSocketFromRoom(padId: string, socket: Socket): void {
    socket.leave(this.socketRoomName(padId));
    const room = this.rooms.get(padId);
    if (!room || room.destroyed) return;

    const peer = room.sockets.get(socket.id);
    if (peer && peer.awarenessClientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(
        room.awareness,
        Array.from(peer.awarenessClientIds),
        'disconnect',
      );
    }
    room.sockets.delete(socket.id);

    if (room.sockets.size === 0) {
      this.flushRoomUpdates(room);
      this.createAutoSnapshotIfChanged(room, 'Session auto-save');
      this.scheduleEvictIfIdle(room);
    }
  }

  private scheduleEvictIfIdle(room: ActiveRoom): void {
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.evictTimer = setTimeout(() => {
      if (room.sockets.size === 0) {
        this.destroyRoom(room, true);
      }
    }, ROOM_IDLE_EVICT_MS);
  }

  private destroyRoom(room: ActiveRoom, flushFirst: boolean): void {
    if (room.destroyed) return;
    if (flushFirst) {
      this.flushRoomUpdates(room);
    }
    room.destroyed = true;
    if (room.flushTimer) clearTimeout(room.flushTimer);
    if (room.snapshotTimer) clearTimeout(room.snapshotTimer);
    if (room.evictTimer) clearTimeout(room.evictTimer);
    room.awareness.destroy();
    room.doc.destroy();
    this.rooms.delete(room.padId);
  }

  shutdown(): void {
    for (const room of Array.from(this.rooms.values())) {
      this.destroyRoom(room, true);
    }
  }
}
