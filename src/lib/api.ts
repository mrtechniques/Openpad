import type {
  AnonymousSessionInfo,
  CreatePadPayload,
  CreatePadResponse,
  EditorMode,
  EnterSecretCodeResponse,
  PadActivityItem,
  PadGetResponse,
  PadMetadata,
  PadSnapshotItem,
  SessionBootstrapResponse,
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

export function fetchCurrentSession(): Promise<SessionBootstrapResponse> {
  return apiRequest<SessionBootstrapResponse>('/api/session');
}

export function createNewPad(payload?: CreatePadPayload): Promise<CreatePadResponse> {
  return apiRequest<CreatePadResponse>('/api/auth/create-pad', {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });
}

export function enterSecretCode(secretCode: string): Promise<EnterSecretCodeResponse> {
  return apiRequest<EnterSecretCodeResponse>('/api/auth/enter-code', {
    method: 'POST',
    body: JSON.stringify({ secretCode }),
  });
}

export function logoutSession(): Promise<{ loggedOut: boolean }> {
  return apiRequest<{ loggedOut: boolean }>('/api/auth/logout', {
    method: 'POST',
  });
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

export function fetchPad(slug: string): Promise<PadGetResponse> {
  return apiRequest<PadGetResponse>(`/api/pads/${encodeURIComponent(slug)}`);
}

export function unlockPad(slug: string, password: string): Promise<{
  unlocked: boolean;
  pad: PadMetadata;
  isOwner: boolean;
  canEdit: boolean;
  session?: AnonymousSessionInfo;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}/unlock`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export function updatePad(slug: string, payload: UpdatePadPayload): Promise<{ pad: PadMetadata }> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export function regenerateSecretCode(slug: string): Promise<{
  secretCode: string;
  pad: PadMetadata;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}/regenerate-code`, {
    method: 'POST',
  });
}

export function manageCollaboratorCode(
  slug: string,
  action: 'generate' | 'revoke',
): Promise<{ collaboratorCode: string | null; pad: PadMetadata }> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}/collaborator-code`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
}

export function forceSavePad(slug: string): Promise<{ saved: boolean; savedAt: string }> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}/save`, {
    method: 'POST',
  });
}

export function deletePad(slug: string): Promise<{ deleted: boolean }> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  });
}

export function fetchSnapshots(slug: string): Promise<{ snapshots: PadSnapshotItem[] }> {
  return apiRequest<{ snapshots: PadSnapshotItem[] }>(
    `/api/pads/${encodeURIComponent(slug)}/snapshots`,
  );
}

export function createManualSnapshot(
  slug: string,
  summary?: string,
): Promise<{ snapshot: PadSnapshotItem }> {
  return apiRequest<{ snapshot: PadSnapshotItem }>(
    `/api/pads/${encodeURIComponent(slug)}/snapshots`,
    {
      method: 'POST',
      body: JSON.stringify({ summary }),
    },
  );
}

export function restoreSnapshot(
  slug: string,
  snapshotId: string,
): Promise<{ snapshot: PadSnapshotItem }> {
  return apiRequest<{ snapshot: PadSnapshotItem }>(
    `/api/pads/${encodeURIComponent(slug)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
    {
      method: 'POST',
    },
  );
}

export function fetchPadActivity(slug: string): Promise<{ activities: PadActivityItem[] }> {
  return apiRequest<{ activities: PadActivityItem[] }>(
    `/api/pads/${encodeURIComponent(slug)}/activity`,
  );
}

export function fetchPadContent(slug: string): Promise<{
  title: string;
  editorMode: EditorMode;
  text: string;
  html: string;
}> {
  return apiRequest(`/api/pads/${encodeURIComponent(slug)}/content`);
}
