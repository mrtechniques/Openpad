import crypto from 'node:crypto';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { Server as SocketIOServer, Socket } from 'socket.io';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { EditorMode, PadMetadata } from '../shared/types.ts';
import type { OpenPadDatabase, PadRecord, SnapshotRecord } from './db.ts';
import {
  accessCookieName,
  hashToken,
  isValidSlug,
  ownerCookieName,
  parseCookieHeader,
  safeEqualHash,
  sanitizeRichHtml,
} from './security.ts';

const SYNC_FLUSH_DELAY_MS = 450;
const AUTO_SNAPSHOT_INTERVAL_MS = 20_000;
const ROOM_IDLE_EVICT_MS = 10_000;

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

interface ActiveRoom {
  padId: string;
  slug: string;
  editorMode: EditorMode;
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  sockets: Map<string, Set<number>>; // socketId -> Set<awarenessClientId>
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
          const slug =
            payload && typeof payload === 'object' && 'slug' in payload
              ? String((payload as { slug: unknown }).slug)
              : '';

          if (!isValidSlug(slug)) {
            ack?.({ ok: false, error: 'Invalid pad identifier.' });
            return;
          }

          const pad = this.db.getPadBySlug(slug);
          if (!pad) {
            ack?.({ ok: false, error: 'Pad not found or expired.' });
            return;
          }

          const cookies = parseCookieHeader(socket.handshake.headers.cookie);
          if (!this.canAccessPad(pad, cookies)) {
            ack?.({ ok: false, error: 'Authorization required to access this pad.' });
            return;
          }

          // Leave any prior pad room if socket switches pads
          if (joinedPadId && joinedPadId !== pad.id) {
            this.removeSocketFromRoom(joinedPadId, socket);
          }

          const room = this.getOrCreateRoom(pad);
          joinedPadId = pad.id;
          socket.join(this.socketRoomName(pad.id));

          if (!room.sockets.has(socket.id)) {
            room.sockets.set(socket.id, new Set<number>());
          }
          if (room.evictTimer) {
            clearTimeout(room.evictTimer);
            room.evictTimer = null;
          }

          // Send Yjs Sync Step 1 from server -> client
          const encoder = encoding.createEncoder();
          syncProtocol.writeSyncStep1(encoder, room.doc);
          socket.emit('yjs:sync', Buffer.from(encoding.toUint8Array(encoder)));

          // Send existing awareness states to joining client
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

        try {
          const bytes = this.toUint8Array(rawMessage);
          if (!bytes || bytes.byteLength === 0 || bytes.byteLength > 1_000_000) return;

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

  private toSafeMetadata(pad: PadRecord): PadMetadata {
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

  private toUint8Array(raw: unknown): Uint8Array | null {
    if (raw instanceof Uint8Array) return raw;
    if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
    if (Buffer.isBuffer(raw)) return new Uint8Array(raw);
    if (Array.isArray(raw)) return new Uint8Array(raw);
    return null;
  }

  canAccessPad(pad: PadRecord, cookies: Record<string, string>): boolean {
    if (pad.visibility === 'PUBLIC' || pad.visibility === 'UNLISTED') {
      return true;
    }
    const ownerToken = cookies[ownerCookieName(pad.slug)];
    if (ownerToken && safeEqualHash(hashToken(ownerToken), pad.ownerTokenHash)) {
      return true;
    }
    const accessToken = cookies[accessCookieName(pad.slug)];
    if (accessToken && this.db.hasValidAccessGrant(pad.id, hashToken(accessToken))) {
      return true;
    }
    return false;
  }

  isOwner(pad: PadRecord, cookies: Record<string, string>): boolean {
    const ownerToken = cookies[ownerCookieName(pad.slug)];
    if (!ownerToken) return false;
    return safeEqualHash(hashToken(ownerToken), pad.ownerTokenHash);
  }

  getOrCreateRoom(pad: PadRecord): ActiveRoom {
    const existing = this.rooms.get(pad.id);
    if (existing && !existing.destroyed) {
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
      slug: pad.slug,
      editorMode: pad.editorMode,
      doc,
      awareness,
      sockets: new Map<string, Set<number>>(),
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

      // Broadcast delta update to all connected clients in this pad room (except sender if socket.id)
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
        this.io.to(roomChannel).emit('pad:save-status', { status: 'saving' });
      }

      room.pendingUpdates.push(update);
      this.scheduleFlush(room);
      this.scheduleSnapshot(room);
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
          const tracked = room.sockets.get(origin)!;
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
      // Compact updates if too many rows accumulate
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
    this.db.logActivity(pad.id, 'SNAPSHOT_CREATED', 'collaborator', { version: snap.version, summary });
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

  restoreSnapshot(pad: PadRecord, snapshot: SnapshotRecord): SnapshotRecord {
    const room = this.getOrCreateRoom(pad);
    this.flushRoomUpdates(room);

    // Preserve current state as an immutable pre-restore snapshot if it changed
    this.createAutoSnapshotIfChanged(room, `Before restoring v${snapshot.version}`);

    // Apply restored content inside a fresh Yjs transaction so CRDT clocks advance for all peers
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
      const clonedNodes = snapFrag.toArray().map((n) => cloneXmlNode(n as Y.XmlElement | Y.XmlText));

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

  broadcastMetadataUpdate(pad: PadRecord): void {
    if (!this.io) return;
    this.io.to(this.socketRoomName(pad.id)).emit('pad:metadata-updated', this.toSafeMetadata(pad));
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

    const clientIds = room.sockets.get(socket.id);
    if (clientIds && clientIds.size > 0) {
      awarenessProtocol.removeAwarenessStates(room.awareness, Array.from(clientIds), 'disconnect');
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
