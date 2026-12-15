import type { AddressInfo } from 'node:net';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import { io as ioClient, type Socket } from 'socket.io-client';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOpenPadServer } from '../server.ts';
import { parseCanonicalPath } from '../shared/path.ts';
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

async function resolvePad(
  baseUrl: string,
  path: string,
  cookies: Record<string, string> = {},
  inviteToken?: string,
) {
  const res = await fetch(`${baseUrl}/api/pads/resolve`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'OpenPad',
      ...(Object.keys(cookies).length > 0 ? { Cookie: formatCookieHeader(cookies) } : {}),
    },
    body: JSON.stringify({ path, inviteToken }),
  });
  const setCookies = extractCookieMap(res.headers.getSetCookie());
  const mergedCookies = { ...cookies, ...setCookies };
  const data = (await res.json()) as {
    pad: {
      id: string;
      canonicalPath: string;
      displayPath: string;
      title: string;
      editorMode: 'PLAIN' | 'RICH';
      visibility: string;
      hasPassword: boolean;
      hasOwnerRecoveryKey: boolean;
    };
    created: boolean;
    locked: boolean;
    requiresOwnerAuth: boolean;
    isOwner: boolean;
    canEdit: boolean;
    hasAccess: boolean;
    error?: string;
  };
  return { status: res.status, data, cookies: mergedCookies };
}

function connectYjsPeer(
  baseUrl: string,
  path: string,
  cookies: Record<string, string> = {},
): Promise<{
  socket: Socket;
  doc: Y.Doc;
  disconnect: () => void;
}> {
  const cookieHeader = formatCookieHeader(cookies);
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
      socket.emit('pad:join', { path }, (resp: { ok: boolean; error?: string }) => {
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

describe('OpenPad URL-Based Routing, Canonical Paths, Yjs Sync, Privacy & Recovery', () => {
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

  it('validates and normalizes canonical URL paths while rejecting traversal and reserved routes', () => {
    expect(parseCanonicalPath('/')).toEqual({
      ok: true,
      canonicalPath: 'root',
      displayPath: '/',
      segments: [],
    });
    expect(parseCanonicalPath('/123/')).toEqual({
      ok: true,
      canonicalPath: '123',
      displayPath: '/123',
      segments: ['123'],
    });
    expect(parseCanonicalPath('/aj/23')).toEqual({
      ok: true,
      canonicalPath: 'aj/23',
      displayPath: '/aj/23',
      segments: ['aj', '23'],
    });
    expect(parseCanonicalPath('/team/meeting/2026')).toEqual({
      ok: true,
      canonicalPath: 'team/meeting/2026',
      displayPath: '/team/meeting/2026',
      segments: ['team', 'meeting', '2026'],
    });
    expect(parseCanonicalPath('/../secret').ok).toBe(false);
    expect(parseCanonicalPath('/aj//23').ok).toBe(false);
    expect(parseCanonicalPath('/api/pads').ok).toBe(false);
    expect(parseCanonicalPath('/bad$char').ok).toBe(false);
  });

  it('Test 1-3: resolves root "/" immediately, persists edits across reconnect/refresh, and grants owner only to creator', async () => {
    // First visit to "/" creates root pad and sets owner cookie
    const first = await resolvePad(baseUrl, '/');
    expect(first.status).toBe(201);
    expect(first.data.created).toBe(true);
    expect(first.data.pad.canonicalPath).toBe('root');
    expect(first.data.pad.displayPath).toBe('/');
    expect(first.data.isOwner).toBe(true);
    expect(first.data.hasAccess).toBe(true);

    const peer1 = await connectYjsPeer(baseUrl, '/', first.cookies);
    peer1.doc.getText('plain').insert(0, 'Root notepad note');
    await new Promise((r) => setTimeout(r, 150));

    const saveRes = await fetch(`${baseUrl}/api/pads/${first.data.pad.id}/save`, {
      method: 'POST',
      headers: {
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(first.cookies),
      },
    });
    expect(saveRes.status).toBe(200);
    peer1.disconnect();

    // Second browser refreshes / visits "/" -> same document, NOT owner, sees persisted text
    const second = await resolvePad(baseUrl, '/');
    expect(second.status).toBe(200);
    expect(second.data.created).toBe(false);
    expect(second.data.pad.id).toBe(first.data.pad.id);
    expect(second.data.isOwner).toBe(false);
    expect(second.data.hasAccess).toBe(true);

    const peer2 = await connectYjsPeer(baseUrl, '/', second.cookies);
    await new Promise((r) => setTimeout(r, 150));
    expect(peer2.doc.getText('plain').toString()).toBe('Root notepad note');
    peer2.disconnect();
  });

  it('Test 4-7: isolates /123, /aj/23, /team/23, /team/meeting and syncs simultaneous edits on /aj/23', async () => {
    const p123 = await resolvePad(baseUrl, '/123');
    const paj23 = await resolvePad(baseUrl, '/aj/23');
    const pteam23 = await resolvePad(baseUrl, '/team/23');
    const pmeeting = await resolvePad(baseUrl, '/team/meeting');

    expect(p123.data.pad.id).not.toBe(paj23.data.pad.id);
    expect(paj23.data.pad.id).not.toBe(pteam23.data.pad.id);
    expect(pteam23.data.pad.id).not.toBe(pmeeting.data.pad.id);

    // Two browsers open /aj/23 and edit simultaneously
    const browserA = await connectYjsPeer(baseUrl, '/aj/23', paj23.cookies);
    const secondVisit = await resolvePad(baseUrl, '/aj/23');
    const browserB = await connectYjsPeer(baseUrl, '/aj/23', secondVisit.cookies);

    browserA.doc.getText('plain').insert(0, 'Alpha ');
    await new Promise((r) => setTimeout(r, 150));
    browserB.doc.getText('plain').insert(6, 'Beta');
    await new Promise((r) => setTimeout(r, 200));

    expect(browserA.doc.getText('plain').toString()).toBe('Alpha Beta');
    expect(browserB.doc.getText('plain').toString()).toBe('Alpha Beta');

    // /123 and /team/23 remain completely empty
    const p123Content = await fetch(`${baseUrl}/api/pads/${p123.data.pad.id}/content`, {
      headers: { Cookie: formatCookieHeader(p123.cookies) },
    });
    expect(((await p123Content.json()) as { text: string }).text).toBe('');

    const pteam23Content = await fetch(`${baseUrl}/api/pads/${pteam23.data.pad.id}/content`, {
      headers: { Cookie: formatCookieHeader(pteam23.cookies) },
    });
    expect(((await pteam23Content.json()) as { text: string }).text).toBe('');

    browserA.disconnect();
    browserB.disconnect();
  });

  it('Test 8-9: applies Private mode, Argon2id password protection, and read-only WebSocket enforcement', async () => {
    const created = await resolvePad(baseUrl, '/engineering/notes');
    const ownerCookieHeader = formatCookieHeader(created.cookies);
    const padId = created.data.pad.id;

    // Non-owner cannot change settings
    const guestAttempt = await fetch(`${baseUrl}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ title: 'Hijack' }),
    });
    expect(guestAttempt.status).toBe(403);

    // Owner sets pad to PRIVATE -> unauthorized visitor cannot join WebSocket or fetch content
    const privRes = await fetch(`${baseUrl}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ visibility: 'PRIVATE' }),
    });
    expect(privRes.status).toBe(200);

    const visitor = await resolvePad(baseUrl, '/engineering/notes');
    expect(visitor.data.hasAccess).toBe(false);
    expect(visitor.data.requiresOwnerAuth).toBe(true);
    await expect(connectYjsPeer(baseUrl, '/engineering/notes')).rejects.toThrow();

    // Owner creates explicit invite link for Private pad -> visitor redeems and gains access
    const inviteRes = await fetch(`${baseUrl}/api/pads/${padId}/invite`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({ action: 'generate', permission: 'READ' }),
    });
    const { inviteToken } = (await inviteRes.json()) as { inviteToken: string };
    const invited = await resolvePad(baseUrl, '/engineering/notes', {}, inviteToken);
    expect(invited.data.hasAccess).toBe(true);
    expect(invited.data.canEdit).toBe(false);

    // Invited READ-ONLY peer's WebSocket writes are rejected by the server
    const ownerPeer = await connectYjsPeer(baseUrl, '/engineering/notes', created.cookies);
    const readOnlyPeer = await connectYjsPeer(baseUrl, '/engineering/notes', invited.cookies);
    readOnlyPeer.doc.getText('plain').insert(0, 'ILLEGAL WRITE');
    await new Promise((r) => setTimeout(r, 200));
    expect(ownerPeer.doc.getText('plain').toString()).toBe('');
    ownerPeer.disconnect();
    readOnlyPeer.disconnect();

    // Owner switches to PASSWORD_PROTECTED -> Argon2id unlock works
    await fetch(`${baseUrl}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: ownerCookieHeader,
      },
      body: JSON.stringify({
        visibility: 'PASSWORD_PROTECTED',
        password: 'url-pad-password',
        linkAccessEnabled: true,
        allowEditing: true,
      }),
    });

    const lockedCheck = await resolvePad(baseUrl, '/engineering/notes');
    expect(lockedCheck.data.locked).toBe(true);

    const badPass = await fetch(`${baseUrl}/api/pads/${padId}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ password: 'wrong' }),
    });
    expect(badPass.status).toBe(401);

    const goodPass = await fetch(`${baseUrl}/api/pads/${padId}/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ password: 'url-pad-password' }),
    });
    expect(goodPass.status).toBe(200);
  });

  it('Test 10-12: switches editor mode preserving content, restores version preserving history, recovers ownership, and exports Markdown', async () => {
    const created = await resolvePad(baseUrl, '/projects/openpad/discussion');
    const padId = created.data.pad.id;
    let ownerCookies = created.cookies;

    const peer = await connectYjsPeer(baseUrl, '/projects/openpad/discussion', ownerCookies);
    peer.doc.getText('plain').insert(0, 'Version One');
    await new Promise((r) => setTimeout(r, 150));

    // Checkpoint v2
    const snapRes = await fetch(`${baseUrl}/api/pads/${padId}/snapshots`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
      body: JSON.stringify({ summary: 'Baseline' }),
    });
    const { snapshot: v2 } = (await snapRes.json()) as { snapshot: { id: string } };

    // Edit further
    peer.doc.getText('plain').insert(11, ' + Unwanted');
    await new Promise((r) => setTimeout(r, 150));

    // Restore v2 -> document reverts cleanly and earlier snapshots remain in history
    const restoreRes = await fetch(`${baseUrl}/api/pads/${padId}/snapshots/${v2.id}/restore`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'OpenPad', Cookie: formatCookieHeader(ownerCookies) },
    });
    expect(restoreRes.status).toBe(200);
    await new Promise((r) => setTimeout(r, 180));
    expect(peer.doc.getText('plain').toString()).toBe('Version One');

    const snapsAfter = await fetch(`${baseUrl}/api/pads/${padId}/snapshots`, {
      headers: { Cookie: formatCookieHeader(ownerCookies) },
    });
    const { snapshots } = (await snapsAfter.json()) as { snapshots: Array<{ summary: string }> };
    expect(snapshots.length).toBeGreaterThanOrEqual(3);

    // Mode switch PLAIN -> RICH preserves text
    const modeRes = await fetch(`${baseUrl}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(ownerCookies),
      },
      body: JSON.stringify({ editorMode: 'RICH' }),
    });
    expect(modeRes.status).toBe(200);

    const richContent = await fetch(`${baseUrl}/api/pads/${padId}/content`, {
      headers: { Cookie: formatCookieHeader(ownerCookies) },
    });
    const richJson = (await richContent.json()) as { text: string; editorMode: string };
    expect(richJson.editorMode).toBe('RICH');
    expect(richJson.text).toContain('Version One');

    // Generate & use Owner Recovery Key from a fresh browser without cookies
    const recGenRes = await fetch(`${baseUrl}/api/pads/${padId}/recovery-key`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'OpenPad', Cookie: formatCookieHeader(ownerCookies) },
    });
    const { recoveryKey } = (await recGenRes.json()) as { recoveryKey: string };
    expect(recoveryKey).toMatch(/^OPR-/);

    const claimRes = await fetch(`${baseUrl}/api/pads/${padId}/recover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'OpenPad' },
      body: JSON.stringify({ recoveryKey }),
    });
    expect(claimRes.status).toBe(200);
    const claimedJson = (await claimRes.json()) as { isOwner: boolean };
    expect(claimedJson.isOwner).toBe(true);
    ownerCookies = extractCookieMap(claimRes.headers.getSetCookie());

    // Old owner cookies are invalidated once ownership is recovered
    const staleAttempt = await fetch(`${baseUrl}/api/pads/${padId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'OpenPad',
        Cookie: formatCookieHeader(created.cookies),
      },
      body: JSON.stringify({ title: 'Stale' }),
    });
    expect(staleAttempt.status).toBe(403);

    // Export Markdown test
    const md = convertToMarkdown('Discussion', 'RICH', 'Version One', '<p>Version <strong>One</strong></p>');
    expect(md).toContain('# Discussion');
    expect(md).toContain('**One**');

    peer.disconnect();
  });
});
