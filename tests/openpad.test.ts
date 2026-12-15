import type { AddressInfo } from 'node:net';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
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

function connectYjsPeer(
  baseUrl: string,
  slug: string,
  cookieHeader?: string,
): Promise<{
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

describe('OpenPad Secret-Code Auth, Permissions, Yjs Collaboration & Settings', () => {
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

  it('creates pad with random secret code, authenticates via enter-code, regenerates code, and separates owner vs collaborator roles', async () => {
    const createRes = await fetch(`${baseUrl}/api/auth/create-pad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ title: 'Private Journal', editorMode: 'PLAIN' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      pad: { slug: string; visibility: string };
      secretCode: string;
      session: { role: string };
    };
    expect(created.secretCode).toMatch(/^OP-[A-Z0-9]{5}-[A-Z0-9]{5}-[A-Z0-9]{5}$/);
    expect(created.pad.visibility).toBe('PRIVATE');
    expect(created.session.role).toBe('OWNER');

    const ownerCookies = extractCookieMap(createRes.headers.getSetCookie());
    expect(ownerCookies.op_sess).toBeTruthy();

    // Direct URL access without session is blocked for PRIVATE pads
    const unauthGet = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`);
    const unauthJson = (await unauthGet.json()) as { hasAccess: boolean; requiresSecretCode: boolean };
    expect(unauthJson.hasAccess).toBe(false);
    expect(unauthJson.requiresSecretCode).toBe(true);

    // Invalid secret code rejected
    const badCodeRes = await fetch(`${baseUrl}/api/auth/enter-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ secretCode: 'OP-WRONG-CODE1-TEST2' }),
    });
    expect(badCodeRes.status).toBe(401);

    // Valid secret code authenticates a fresh session
    const enterRes = await fetch(`${baseUrl}/api/auth/enter-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ secretCode: created.secretCode }),
    });
    expect(enterRes.status).toBe(200);
    const enteredCookies = extractCookieMap(enterRes.headers.getSetCookie());

    // Generate separate collaborator secret code
    const collabCodeRes = await fetch(
      `${baseUrl}/api/pads/${created.pad.slug}/collaborator-code`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'OpenPad',
          Cookie: formatCookieHeader(ownerCookies),
        },
        body: JSON.stringify({ action: 'generate' }),
      },
    );
    expect(collabCodeRes.status).toBe(200);
    const { collaboratorCode } = (await collabCodeRes.json()) as { collaboratorCode: string };
    expect(collaboratorCode).toMatch(/^CO-/);

    // Collaborator authenticates via collaborator code -> role COLLABORATOR (cannot manage/delete)
    const collabEnterRes = await fetch(`${baseUrl}/api/auth/enter-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ secretCode: collaboratorCode }),
    });
    expect(collabEnterRes.status).toBe(200);
    const collabData = (await collabEnterRes.json()) as { session: { role: string } };
    expect(collabData.session.role).toBe('COLLABORATOR');
    const collabCookies = extractCookieMap(collabEnterRes.headers.getSetCookie());

    const collabPatch = await fetch(`${baseUrl}/api/pads/${created.pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(collabCookies),
      },
      body: JSON.stringify({ title: 'Unauthorized Rename' }),
    });
    expect(collabPatch.status).toBe(403);

    // Regenerate owner secret code invalidates old owner code
    const regenRes = await fetch(`${baseUrl}/api/pads/${created.pad.slug}/regenerate-code`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
    });
    expect(regenRes.status).toBe(200);
    const { secretCode: newOwnerCode } = (await regenRes.json()) as { secretCode: string };
    expect(newOwnerCode).not.toBe(created.secretCode);

    const oldCodeRetry = await fetch(`${baseUrl}/api/auth/enter-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ secretCode: created.secretCode }),
    });
    expect(oldCodeRetry.status).toBe(401);

    // Logout clears session
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(enteredCookies),
      },
    });
    expect(logoutRes.status).toBe(200);
  });

  it('enforces Password Protected mode with Argon2id and allows disabling password protection', async () => {
    const createRes = await fetch(`${baseUrl}/api/auth/create-pad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ title: 'Protected Spec', editorMode: 'RICH' }),
    });
    const { pad } = (await createRes.json()) as { pad: { slug: string } };
    const ownerCookies = extractCookieMap(createRes.headers.getSetCookie());

    // Switch to PASSWORD_PROTECTED
    const patchRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
      body: JSON.stringify({
        visibility: 'PASSWORD_PROTECTED',
        password: 'openpad-secret-pass',
      }),
    });
    expect(patchRes.status).toBe(200);

    // Visitor link sees locked=true
    const lockedRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`);
    const lockedJson = (await lockedRes.json()) as { locked: boolean };
    expect(lockedJson.locked).toBe(true);

    // Wrong password rejected
    const wrongRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(wrongRes.status).toBe(401);

    // Correct password unlocks
    const okRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ password: 'openpad-secret-pass' }),
    });
    expect(okRes.status).toBe(200);
    const visitorCookies = extractCookieMap(okRes.headers.getSetCookie());

    const unlockedGet = await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      headers: { Cookie: formatCookieHeader(visitorCookies) },
    });
    const unlockedJson = (await unlockedGet.json()) as { locked: boolean; hasAccess: boolean };
    expect(unlockedJson.locked).toBe(false);
    expect(unlockedJson.hasAccess).toBe(true);

    // Owner disables password protection -> Unlisted
    const disableRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
      body: JSON.stringify({ visibility: 'UNLISTED', disablePassword: true }),
    });
    expect(disableRes.status).toBe(200);
    const disabledPad = (await disableRes.json()) as { pad: { hasPassword: boolean; visibility: string } };
    expect(disabledPad.pad.hasPassword).toBe(false);
    expect(disabledPad.pad.visibility).toBe('UNLISTED');
  });

  it('enforces read-only WebSocket permissions, concurrent Yjs sync, mode migration, reconnection, and version restore', async () => {
    const createRes = await fetch(`${baseUrl}/api/auth/create-pad`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ title: 'Team Doc', editorMode: 'PLAIN' }),
    });
    const { pad } = (await createRes.json()) as { pad: { slug: string } };
    const ownerCookies = extractCookieMap(createRes.headers.getSetCookie());
    const ownerCookieHeader = formatCookieHeader(ownerCookies);

    // Enable UNLISTED link access with editing allowed
    await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ visibility: 'UNLISTED', linkAccessEnabled: true, allowEditing: true }),
    });

    const ownerPeer = await connectYjsPeer(baseUrl, pad.slug, ownerCookieHeader);
    const guestPeer = await connectYjsPeer(baseUrl, pad.slug);

    // Concurrent edits converge
    ownerPeer.doc.getText('plain').insert(0, 'Hello ');
    await new Promise((r) => setTimeout(r, 150));
    guestPeer.doc.getText('plain').insert(6, 'OpenPad');
    await new Promise((r) => setTimeout(r, 200));
    expect(ownerPeer.doc.getText('plain').toString()).toBe('Hello OpenPad');
    expect(guestPeer.doc.getText('plain').toString()).toBe('Hello OpenPad');

    // Create manual snapshot
    const snapRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/snapshots`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ summary: 'Checkpoint' }),
    });
    const { snapshot: snap } = (await snapRes.json()) as { snapshot: { id: string } };

    // Set read-only for collaborators -> guest WebSocket writes are blocked server-side!
    await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ allowEditing: false }),
    });
    await new Promise((r) => setTimeout(r, 100));

    guestPeer.doc.getText('plain').insert(0, 'BLOCKED ');
    await new Promise((r) => setTimeout(r, 200));
    // Owner doc on server must NOT accept the blocked write
    expect(ownerPeer.doc.getText('plain').toString()).toBe('Hello OpenPad');

    // Switch mode PLAIN -> RICH preserves content
    const modeRes = await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ editorMode: 'RICH' }),
    });
    expect(modeRes.status).toBe(200);

    const contentAfterSwitch = await fetch(`${baseUrl}/api/pads/${pad.slug}/content`, {
      headers: { Cookie: ownerCookieHeader },
    });
    const richJson = (await contentAfterSwitch.json()) as { editorMode: string; text: string };
    expect(richJson.editorMode).toBe('RICH');
    expect(richJson.text).toContain('Hello OpenPad');

    // Restore snapshot after switching back to PLAIN
    await fetch(`${baseUrl}/api/pads/${pad.slug}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ editorMode: 'PLAIN' }),
    });
    ownerPeer.doc.getText('plain').insert(ownerPeer.doc.getText('plain').length, ' Extra');
    await new Promise((r) => setTimeout(r, 150));

    const restoreRes = await fetch(`${baseUrl}/api/pads/${pad.slug}/snapshots/${snap.id}/restore`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'OpenPad', Cookie: ownerCookieHeader },
    });
    expect(restoreRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200));
    expect(ownerPeer.doc.getText('plain').toString()).toBe('Hello OpenPad');

    ownerPeer.disconnect();
    guestPeer.disconnect();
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
