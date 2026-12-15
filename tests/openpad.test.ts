import type { AddressInfo } from 'node:net';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { io as ioClient, type Socket } from 'socket.io-client';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpenPadServer } from '../server.ts';
import { convertToMarkdown } from '../src/lib/export.ts';

function extractCookieMap(setCookieHeaders: string[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const header of setCookieHeaders) {
    const firstPart = header.split(';')[0];
    const eq = firstPart.indexOf('=');
    if (eq !== -1) {
      map[firstPart.slice(0, eq)] = firstPart.slice(eq + 1);
    }
  }
  return map;
}

function formatCookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function connectYjsPeer(baseUrl: string, slug: string, cookieHeader?: string): Promise<{
  socket: Socket;
  doc: Y.Doc;
  disconnect: () => void;
}> {
  return new Promise((resolve, reject) => {
    const doc = new Y.Doc();
    const socket = ioClient(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      extraHeaders: cookieHeader ? { Cookie: cookieHeader } : undefined,
    });

    doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return;
      const encoder = encoding.createEncoder();
      syncProtocol.writeUpdate(encoder, update);
      socket.emit('yjs:sync', encoding.toUint8Array(encoder));
    });

    socket.on('yjs:sync', (raw: ArrayBuffer | Uint8Array) => {
      const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
      const decoder = decoding.createDecoder(bytes);
      const encoder = encoding.createEncoder();
      syncProtocol.readSyncMessage(decoder, encoder, doc, 'remote');
      if (encoding.length(encoder) > 0) {
        socket.emit('yjs:sync', encoding.toUint8Array(encoder));
      }
    });

    socket.on('connect', () => {
      socket.emit('pad:join', { slug }, (resp: { ok: boolean; error?: string }) => {
        if (!resp?.ok) {
          socket.disconnect();
          reject(new Error(resp?.error || 'Failed to join'));
          return;
        }
        const encoder = encoding.createEncoder();
        syncProtocol.writeSyncStep1(encoder, doc);
        socket.emit('yjs:sync', encoding.toUint8Array(encoder));
        resolve({
          socket,
          doc,
          disconnect: () => {
            socket.disconnect();
            doc.destroy();
          },
        });
      });
    });

    socket.on('connect_error', (err) => reject(err));
  });
}

describe('OpenPad End-to-End Backend & Yjs Collaboration', () => {
  let baseUrl = '';
  let closeServer: () => Promise<void>;

  beforeAll(async () => {
    const { server, db, collab } = createOpenPadServer({ dbPath: ':memory:' });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
    closeServer = async () => {
      collab.shutdown();
      db.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    };
  });

  afterAll(async () => {
    await closeServer();
  });

  it('creates, retrieves, updates, and deletes pads with owner capability verification', async () => {
    const createRes = await fetch(`${baseUrl}/api/pads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({
        title: 'Engineering Spec',
        editorMode: 'PLAIN',
        visibility: 'UNLISTED',
      }),
    });

    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      pad: { slug: string; title: string; editorMode: string; visibility: string };
      isOwner: boolean;
    };
    expect(created.pad.slug.length).toBeGreaterThanOrEqual(10);
    expect(created.pad.title).toBe('Engineering Spec');
    expect(created.isOwner).toBe(true);

    const setCookies = createRes.headers.getSetCookie();
    const ownerCookies = extractCookieMap(setCookies);
    expect(ownerCookies[`op_own_${created.pad.slug}`]).toBeTruthy();

    // Non-owner cannot rename or delete
    const unauthPatch = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({ title: 'Hijacked Title' }),
    });
    expect(unauthPatch.status).toBe(403);

    const unauthDelete = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`, {
      method: 'DELETE',
      headers: { 'X-Requested-With': 'OpenPad' },
    });
    expect(unauthDelete.status).toBe(403);

    // Owner can rename
    const authPatch = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
      body: JSON.stringify({ title: 'Updated Spec', visibility: 'PUBLIC' }),
    });
    expect(authPatch.status).toBe(200);
    const patched = (await authPatch.json()) as { pad: { title: string; visibility: string } };
    expect(patched.pad.title).toBe('Updated Spec');
    expect(patched.pad.visibility).toBe('PUBLIC');

    // Public listing includes it
    const publicRes = await fetch(`${baseUrl}/api/pads/public`);
    const publicData = (await publicRes.json()) as { pads: Array<{ slug: string }> };
    expect(publicData.pads.some((p) => p.slug === created.pad.slug)).toBe(true);

    // Owner can delete
    const deleteRes = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
    });
    expect(deleteRes.status).toBe(200);

    const getAfterDelete = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`);
    expect(getAfterDelete.status).toBe(404);
  });

  it('enforces Argon2id password protection and issues access grant cookies', async () => {
    const createRes = await fetch(`${baseUrl}/api/pads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({
        title: 'Secret Notes',
        editorMode: 'RICH',
        visibility: 'PASSWORD_PROTECTED',
        password: 'correct-horse-battery',
      }),
    });
    expect(createRes.status).toBe(201);
    const { pad } = (await createRes.json()) as { pad: { slug: string } };

    // Visitor without cookie sees locked state
    const lockedRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`);
    const lockedJson = (await lockedRes.json()) as { locked: boolean; hasAccess: boolean };
    expect(lockedJson.locked).toBe(true);
    expect(lockedJson.hasAccess).toBe(false);

    // Wrong password rejected
    const wrongRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/unlock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({ password: 'wrong-password' }),
    });
    expect(wrongRes.status).toBe(401);

    // Correct password issues access cookie
    const rightRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/unlock`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({ password: 'correct-horse-battery' }),
    });
    expect(rightRes.status).toBe(200);
    const visitorCookies = extractCookieMap(rightRes.headers.getSetCookie());
    expect(visitorCookies[`op_acc_${pad.slug}`]).toBeTruthy();

    // Visitor can now read pad & snapshots
    const unlockedRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      headers: { Cookie: formatCookieHeader(visitorCookies) },
    });
    const unlockedJson = (await unlockedRes.json()) as { locked: boolean; isOwner: boolean };
    expect(unlockedJson.locked).toBe(false);
    expect(unlockedJson.isOwner).toBe(false);
  });

  it('synchronizes concurrent Yjs edits across Socket.IO, persists auto-save, restores versions, and handles reconnection', async () => {
    const createRes = await fetch(`${baseUrl}/api/pads`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
      },
      body: JSON.stringify({
        title: 'Collab Pad',
        editorMode: 'PLAIN',
        visibility: 'UNLISTED',
      }),
    });
    const { pad } = (await createRes.json()) as { pad: { slug: string } };
    const ownerCookies = extractCookieMap(createRes.headers.getSetCookie());
    const cookieHeader = formatCookieHeader(ownerCookies);

    // Connect two independent peers
    const peerA = await connectYjsPeer(baseUrl, pad.slug, cookieHeader);
    const peerB = await connectYjsPeer(baseUrl, pad.slug);

    // Peer A inserts initial text
    peerA.doc.getText('plain').insert(0, 'Hello ');
    await new Promise((r) => setTimeout(r, 150));
    expect(peerB.doc.getText('plain').toString()).toBe('Hello ');

    // Simultaneous edit from Peer B and Peer A
    peerB.doc.getText('plain').insert(6, 'World');
    peerA.doc.getText('plain').insert(0, 'OpenPad: ');
    await new Promise((r) => setTimeout(r, 200));

    expect(peerA.doc.getText('plain').toString()).toBe('OpenPad: Hello World');
    expect(peerB.doc.getText('plain').toString()).toBe('OpenPad: Hello World');

    // Wait for debounced auto-save flush to SQLite
    await new Promise((r) => setTimeout(r, 650));

    // Create manual snapshot v2
    const snapRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/snapshots`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: cookieHeader,
      },
      body: JSON.stringify({ summary: 'Milestone 1' }),
    });
    expect(snapRes.status).toBe(201);
    const { snapshot: v2 } = (await snapRes.json()) as { snapshot: { id: string; version: number } };

    // Peer B disconnects, edits offline, and Peer A edits online -> reconnects and converges
    peerB.socket.disconnect();
    peerA.doc.getText('plain').insert(peerA.doc.getText('plain').length, ' [online]');
    peerB.doc.getText('plain').insert(0, '[offline] ');

    await new Promise<void>((resolve) => {
      peerB.socket.once('connect', () => {
        peerB.socket.emit('pad:join', { slug: pad.slug }, () => {
          const encoder = encoding.createEncoder();
          syncProtocol.writeSyncStep1(encoder, peerB.doc);
          peerB.socket.emit('yjs:sync', encoding.toUint8Array(encoder));
          setTimeout(resolve, 200);
        });
      });
      peerB.socket.connect();
    });

    expect(peerA.doc.getText('plain').toString()).toBe(peerB.doc.getText('plain').toString());
    expect(peerA.doc.getText('plain').toString()).toContain('[offline]');
    expect(peerA.doc.getText('plain').toString()).toContain('[online]');

    // Non-owner cannot restore history
    const unauthRestore = await fetch(`${baseUrl}/api/pads/${pad.slug}/snapshots/${v2.id}/restore`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'OpenPad' },
    });
    expect(unauthRestore.status).toBe(403);

    // Owner restores v2 -> connected peers converge back to 'OpenPad: Hello World'
    const restoreRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/snapshots/${v2.id}/restore`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'OpenPad',
        Cookie: cookieHeader,
      },
    });
    expect(restoreRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));

    expect(peerA.doc.getText('plain').toString()).toBe('OpenPad: Hello World');
    expect(peerB.doc.getText('plain').toString()).toBe('OpenPad: Hello World');

    // Verify server persistence via REST content endpoint
    const contentRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/content`);
    const contentJson = (await contentRes.json()) as { text: string };
    expect(contentJson.text).toBe('OpenPad: Hello World');

    peerA.disconnect();
    peerB.disconnect();
  });

  it('exports plain and rich text cleanly to Markdown', () => {
    const plainMd = convertToMarkdown('Notes', 'PLAIN', 'Line 1\nLine 2', '');
    expect(plainMd).toContain('# Notes');
    expect(plainMd).toContain('Line 1\nLine 2');

    const richMd = convertToMarkdown(
      'Rich Doc',
      'RICH',
      'Heading\nBold',
      '<h2>Section</h2><p>Hello <strong>world</strong></p>',
    );
    expect(richMd).toContain('# Rich Doc');
    expect(richMd).toContain('## Section');
    expect(richMd).toContain('**world**');
  });
});
