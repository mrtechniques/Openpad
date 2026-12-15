import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { io, type Socket } from 'socket.io-client';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { CollaboratorPresence, PadMetadata, SaveStatus, SessionRole } from '../../shared/types.ts';

const ANONYMOUS_ANIMALS = [
  'Fox',
  'Heron',
  'Finch',
  'Lynx',
  'Wren',
  'Otter',
  'Crane',
  'Owl',
  'Swift',
  'Badger',
  'Hare',
  'Robin',
];

const ANONYMOUS_TONES = [
  'Cobalt',
  'Amber',
  'Emerald',
  'Crimson',
  'Indigo',
  'Teal',
  'Slate',
  'Coral',
];

export const COLLABORATOR_COLORS = [
  '#2563EB',
  '#D97706',
  '#059669',
  '#DC2626',
  '#7C3AED',
  '#0891B2',
  '#DB2777',
  '#4F46E5',
];

export interface AnonymousIdentity {
  name: string;
  color: string;
}

export function getOrCreateAnonymousIdentity(preferred?: Partial<AnonymousIdentity>): AnonymousIdentity {
  if (preferred?.name && preferred?.color) {
    return { name: preferred.name, color: preferred.color };
  }
  try {
    const raw = sessionStorage.getItem('openpad-identity');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<AnonymousIdentity>;
      if (parsed.name && parsed.color) {
        return { name: parsed.name, color: parsed.color };
      }
    }
  } catch {
    // ignore storage errors
  }

  const tone = ANONYMOUS_TONES[Math.floor(Math.random() * ANONYMOUS_TONES.length)];
  const animal = ANONYMOUS_ANIMALS[Math.floor(Math.random() * ANONYMOUS_ANIMALS.length)];
  const color = COLLABORATOR_COLORS[Math.floor(Math.random() * COLLABORATOR_COLORS.length)];
  const identity = { name: `${tone} ${animal}`, color };

  try {
    sessionStorage.setItem('openpad-identity', JSON.stringify(identity));
  } catch {
    // ignore
  }
  return identity;
}

export interface ProviderCallbacks {
  onStatusChange?: (status: SaveStatus) => void;
  onConnectedChange?: (connected: boolean) => void;
  onSyncedChange?: (synced: boolean) => void;
  onPresenceChange?: (participants: CollaboratorPresence[]) => void;
  onMetadataUpdated?: (pad: PadMetadata) => void;
  onPermissionChange?: (perms: { isOwner: boolean; canEdit: boolean }) => void;
  onPadRestored?: (payload: { version: number; restoredFromVersion: number }) => void;
  onPadDeleted?: () => void;
  onAccessRevoked?: (message: string) => void;
  onError?: (message: string) => void;
}

export class SocketIOYjsProvider {
  public readonly doc: Y.Doc;
  public readonly awareness: awarenessProtocol.Awareness;
  public identity: AnonymousIdentity;
  private socket: Socket;
  private synced = false;
  private connected = false;
  private destroyed = false;
  private callbacks: ProviderCallbacks;
  private listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  constructor(
    private canonicalPath: string,
    callbacks: ProviderCallbacks = {},
    initialIdentity?: Partial<AnonymousIdentity> & { role?: SessionRole; canEdit?: boolean },
  ) {
    this.doc = new Y.Doc();
    this.awareness = new awarenessProtocol.Awareness(this.doc);
    this.identity = getOrCreateAnonymousIdentity(initialIdentity);
    this.callbacks = callbacks;

    this.awareness.setLocalStateField('user', {
      name: this.identity.name,
      color: this.identity.color,
      role: initialIdentity?.role,
      canEdit: initialIdentity?.canEdit,
    });

    this.socket = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 600,
      reconnectionDelayMax: 5000,
    });

    this.bindEvents();
  }

  updateIdentity(next: Partial<AnonymousIdentity>): void {
    this.identity = {
      name: next.name ?? this.identity.name,
      color: next.color ?? this.identity.color,
    };
    try {
      sessionStorage.setItem('openpad-identity', JSON.stringify(this.identity));
    } catch {
      // ignore
    }
    const prev = (this.awareness.getLocalState()?.user as Record<string, unknown>) || {};
    this.awareness.setLocalStateField('user', {
      ...prev,
      name: this.identity.name,
      color: this.identity.color,
    });
  }

  on(event: string, fn: (...args: unknown[]) => void): void {
    if (!this.listeners.has(event)) {
      this.listeners.set(event, new Set());
    }
    this.listeners.get(event)!.add(fn);
  }

  off(event: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(event)?.delete(fn);
  }

  private emitLocal(event: string, ...args: unknown[]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of set) {
      fn(...args);
    }
  }

  private toUint8Array(data: unknown): Uint8Array | null {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (Array.isArray(data)) return new Uint8Array(data);
    return null;
  }

  private bindEvents(): void {
    this.doc.on('update', this.handleLocalDocUpdate);
    this.awareness.on('update', this.handleLocalAwarenessUpdate);
    this.awareness.on('change', this.emitPresence);

    window.addEventListener('online', this.handleNetworkOnline);
    window.addEventListener('offline', this.handleNetworkOffline);

    this.socket.on('connect', () => {
      if (this.destroyed) return;
      this.connected = true;
      this.callbacks.onConnectedChange?.(true);
      this.callbacks.onStatusChange?.('saving');
      this.emitLocal('status', { status: 'connected' });

      const joinTarget = this.canonicalPath === 'root' ? '/' : `/${this.canonicalPath}`;
      this.socket.emit(
        'pad:join',
        { path: joinTarget },
        (resp: { ok: boolean; error?: string; isOwner?: boolean; canEdit?: boolean }) => {
          if (this.destroyed) return;
          if (!resp?.ok) {
            this.callbacks.onError?.(resp?.error || 'Unable to join collaborative session.');
            return;
          }

          if (resp.isOwner !== undefined && resp.canEdit !== undefined) {
            this.callbacks.onPermissionChange?.({
              isOwner: resp.isOwner,
              canEdit: resp.canEdit,
            });
          }

          const encoder = encoding.createEncoder();
          syncProtocol.writeSyncStep1(encoder, this.doc);
          this.socket.emit('yjs:sync', encoding.toUint8Array(encoder));

          const awarenessBytes = awarenessProtocol.encodeAwarenessUpdate(this.awareness, [
            this.doc.clientID,
          ]);
          this.socket.emit('yjs:awareness', awarenessBytes);

          this.synced = true;
          this.callbacks.onSyncedChange?.(true);
          this.callbacks.onStatusChange?.('saved');
          this.emitLocal('sync', true);
          this.emitPresence();
        },
      );
    });

    this.socket.on('disconnect', () => {
      if (this.destroyed) return;
      this.connected = false;
      this.synced = false;
      this.callbacks.onConnectedChange?.(false);
      this.callbacks.onSyncedChange?.(false);
      this.callbacks.onStatusChange?.(navigator.onLine ? 'reconnecting' : 'offline');
      this.emitLocal('status', { status: 'disconnected' });
    });

    this.socket.io.on('reconnect_attempt', () => {
      if (this.destroyed) return;
      this.callbacks.onStatusChange?.(navigator.onLine ? 'reconnecting' : 'offline');
    });

    this.socket.on('yjs:sync', (raw: unknown) => {
      if (this.destroyed) return;
      const bytes = this.toUint8Array(raw);
      if (!bytes) return;

      const decoder = decoding.createDecoder(bytes);
      const encoder = encoding.createEncoder();
      syncProtocol.readSyncMessage(decoder, encoder, this.doc, 'remote');

      if (encoding.length(encoder) > 0) {
        this.socket.emit('yjs:sync', encoding.toUint8Array(encoder));
      }
    });

    this.socket.on('yjs:awareness', (raw: unknown) => {
      if (this.destroyed) return;
      const bytes = this.toUint8Array(raw);
      if (!bytes) return;
      awarenessProtocol.applyAwarenessUpdate(this.awareness, bytes, 'remote');
    });

    this.socket.on('pad:save-status', (payload: { status?: SaveStatus }) => {
      if (this.destroyed || !this.connected) return;
      if (payload?.status) {
        this.callbacks.onStatusChange?.(payload.status);
      }
    });

    this.socket.on('pad:metadata-updated', (pad: PadMetadata) => {
      if (this.destroyed) return;
      this.callbacks.onMetadataUpdated?.(pad);
    });

    this.socket.on('pad:permission-denied', (payload: { error?: string }) => {
      if (this.destroyed) return;
      if (payload?.error) {
        this.callbacks.onError?.(payload.error);
      }
    });

    this.socket.on('pad:access-revoked', (payload: { error?: string }) => {
      if (this.destroyed) return;
      this.callbacks.onAccessRevoked?.(
        payload?.error || 'Access to this document was restricted by the owner.',
      );
    });

    this.socket.on('pad:restored', (payload: { version: number; restoredFromVersion: number }) => {
      if (this.destroyed) return;
      this.callbacks.onPadRestored?.(payload);
    });

    this.socket.on('pad:deleted', () => {
      if (this.destroyed) return;
      this.callbacks.onPadDeleted?.();
    });
  }

  private handleNetworkOnline = () => {
    if (!this.connected && !this.destroyed) {
      this.callbacks.onStatusChange?.('reconnecting');
      this.socket.connect();
    }
  };

  private handleNetworkOffline = () => {
    if (!this.destroyed) {
      this.callbacks.onStatusChange?.('offline');
    }
  };

  private handleLocalDocUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin === 'remote' || origin === 'mode-switch' || this.destroyed) return;
    if (!this.connected) {
      this.callbacks.onStatusChange?.(navigator.onLine ? 'reconnecting' : 'offline');
      return;
    }

    this.callbacks.onStatusChange?.('saving');
    const encoder = encoding.createEncoder();
    syncProtocol.writeUpdate(encoder, update);
    this.socket.emit('yjs:sync', encoding.toUint8Array(encoder));
  };

  private handleLocalAwarenessUpdate = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === 'remote' || !this.connected || this.destroyed) return;
    const changed = changes.added.concat(changes.updated, changes.removed);
    if (changed.length === 0) return;

    const encoded = awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed);
    this.socket.emit('yjs:awareness', encoded);
  };

  private emitPresence = () => {
    const states = this.awareness.getStates();
    const list: CollaboratorPresence[] = [];

    states.forEach((state, clientId) => {
      const user = state.user as
        | { name?: string; color?: string; role?: SessionRole; canEdit?: boolean }
        | undefined;
      list.push({
        clientId,
        name: user?.name || `Guest ${String(clientId).slice(-4)}`,
        color: user?.color || '#2563EB',
        isSelf: clientId === this.doc.clientID,
        role: user?.role,
        canEdit: user?.canEdit,
      });
    });

    list.sort((a, b) => {
      if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    this.callbacks.onPresenceChange?.(list);
  };

  get isSynced(): boolean {
    return this.synced;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    window.removeEventListener('online', this.handleNetworkOnline);
    window.removeEventListener('offline', this.handleNetworkOffline);

    try {
      awarenessProtocol.removeAwarenessStates(this.awareness, [this.doc.clientID], 'local');
    } catch {
      // ignore
    }

    this.doc.off('update', this.handleLocalDocUpdate);
    this.awareness.off('update', this.handleLocalAwarenessUpdate);
    this.awareness.off('change', this.emitPresence);

    this.socket.emit('pad:leave');
    this.socket.disconnect();
    this.awareness.destroy();
    this.doc.destroy();
    this.listeners.clear();
  }
}
