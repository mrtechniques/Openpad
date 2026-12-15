import type {
  AnonymousSessionInfo,
  EditorMode,
  PadActivityItem,
  PadMetadata,
  PadSnapshotItem,
  ResolvePadResponse,
  UpdatePadPayload,
} from '../../shared/types.ts';

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers || {});
  headers.set('X-Requested-With', 'OpenPad');
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, {
    ...init,
    headers,
    credentials: 'include',
  });

  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed with status ${res.status}`);
  }
  return data;
}

export function resolvePadByPath(path: string, inviteToken?: string): Promise<ResolvePadResponse> {
  return apiRequest<ResolvePadResponse>('/api/pads/resolve', {
    method: 'POST',
    body: JSON.stringify({ path, inviteToken: inviteToken || undefined }),
  });
}

export function fetchCurrentSession(): Promise<{ session: AnonymousSessionInfo }> {
  return apiRequest<{ session: AnonymousSessionInfo }>('/api/session');
}

export function updateSessionPersona(payload: {
  displayName?: string;
  color?: string;
}): Promise<{ session: AnonymousSessionInfo }> {
  return apiRequest<{ session: AnonymousSessionInfo }>('/api/session/persona', {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function resetAnonymousSession(): Promise<{ session: AnonymousSessionInfo }> {
  return apiRequest<{ session: AnonymousSessionInfo }>('/api/session/reset', {
    method: 'POST',
  });
}

export function unlockPad(
  padId: string,
  password: string,
): Promise<{
  unlocked: boolean;
  pad: PadMetadata;
  isOwner: boolean;
  canEdit: boolean;
  session?: AnonymousSessionInfo;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/unlock`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function updatePad(padId: string, payload: UpdatePadPayload): Promise<{ pad: PadMetadata }> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function generateOwnerRecoveryKey(padId: string): Promise<{
  recoveryKey: string;
  pad: PadMetadata;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/recovery-key`, {
    method: 'POST',
  });
}

export function recoverPadOwnership(
  padId: string,
  recoveryKey: string,
): Promise<{
  recovered: boolean;
  pad: PadMetadata;
  isOwner: boolean;
  canEdit: boolean;
  session: AnonymousSessionInfo;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/recover`, {
    method: 'POST',
    body: JSON.stringify({ recoveryKey }),
  });
}

export function manageInviteLink(
  padId: string,
  action: 'generate' | 'revoke',
  permission: 'READ' | 'EDIT' = 'EDIT',
): Promise<{ inviteToken: string | null; permission?: 'READ' | 'EDIT'; expiresAt?: string; revoked?: boolean }> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/invite`, {
    method: 'POST',
    body: JSON.stringify({ action, permission }),
  });
}

export function forceSavePad(padId: string): Promise<{ saved: boolean; savedAt: string }> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/save`, {
    method: 'POST',
  });
}

export function deletePad(padId: string): Promise<{ deleted: boolean }> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}`, {
    method: 'DELETE',
  });
}

export function fetchSnapshots(padId: string): Promise<{ snapshots: PadSnapshotItem[] }> {
  return apiRequest<{ snapshots: PadSnapshotItem[] }>(
    `/api/pads/${encodeURIComponent(padId)}/snapshots`,
  );
}

export function createManualSnapshot(
  padId: string,
  summary?: string,
): Promise<{ snapshot: PadSnapshotItem }> {
  return apiRequest<{ snapshot: PadSnapshotItem }>(
    `/api/pads/${encodeURIComponent(padId)}/snapshots`,
    {
      method: 'POST',
      body: JSON.stringify({ summary }),
    },
  );
}

export function restoreSnapshot(
  padId: string,
  snapshotId: string,
): Promise<{ snapshot: PadSnapshotItem }> {
  return apiRequest<{ snapshot: PadSnapshotItem }>(
    `/api/pads/${encodeURIComponent(padId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
    {
      method: 'POST',
    },
  );
}

export function fetchPadActivity(padId: string): Promise<{ activities: PadActivityItem[] }> {
  return apiRequest<{ activities: PadActivityItem[] }>(
    `/api/pads/${encodeURIComponent(padId)}/activity`,
  );
}

export function fetchPadContent(padId: string): Promise<{
  title: string;
  editorMode: EditorMode;
  text: string;
  html: string;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(padId)}/content`);
}
