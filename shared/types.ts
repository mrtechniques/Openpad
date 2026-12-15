export type EditorMode = 'PLAIN' | 'RICH';

export type PadVisibility = 'PUBLIC' | 'UNLISTED' | 'PASSWORD_PROTECTED';

export type PadExpirationOption = 'never' | '1h' | '24h' | '7d' | '30d';

export interface PadMetadata {
  id: string;
  slug: string;
  title: string;
  editorMode: EditorMode;
  visibility: PadVisibility;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface PadGetResponse {
  pad: PadMetadata;
  locked: boolean;
  isOwner: boolean;
  hasAccess: boolean;
  previewText?: string;
}

export interface PublicPadSummary {
  slug: string;
  title: string;
  editorMode: EditorMode;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  excerpt: string;
}

export interface PadSnapshotItem {
  id: string;
  padId: string;
  version: number;
  summary: string;
  contentText: string;
  contentHtml: string;
  createdAt: string;
}

export interface PadActivityItem {
  id: string;
  padId: string;
  action: string;
  actorId: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CreatePadPayload {
  title?: string;
  editorMode: EditorMode;
  visibility: PadVisibility;
  password?: string;
  expiration?: PadExpirationOption;
}

export interface UpdatePadPayload {
  title?: string;
  visibility?: PadVisibility;
  password?: string;
  expiration?: PadExpirationOption;
}

export type SaveStatus = 'saved' | 'saving' | 'reconnecting' | 'offline';

export interface CollaboratorPresence {
  clientId: number;
  name: string;
  color: string;
  isSelf: boolean;
  cursor?: {
    line?: number;
    column?: number;
    selectionLength?: number;
  };
}
