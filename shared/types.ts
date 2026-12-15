export type EditorMode = 'PLAIN' | 'RICH';

export type PadVisibility = 'PUBLIC' | 'UNLISTED' | 'PRIVATE' | 'PASSWORD_PROTECTED';

export type PadExpirationOption = 'never' | '1d' | '7d' | '30d' | 'custom';

export type SessionRole = 'OWNER' | 'COLLABORATOR';

export interface PadMetadata {
  id: string;
  canonicalPath: string;
  displayPath: string;
  title: string;
  editorMode: EditorMode;
  visibility: PadVisibility;
  collaborationEnabled: boolean;
  linkAccessEnabled: boolean;
  allowEditing: boolean;
  autoSaveEnabled: boolean;
  hasPassword: boolean;
  hasOwnerRecoveryKey: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface AnonymousSessionInfo {
  id: string;
  role: SessionRole;
  displayName: string;
  color: string;
  expiresAt: string;
}

export interface ResolvePadResponse {
  pad: PadMetadata;
  created: boolean;
  locked: boolean;
  requiresOwnerAuth: boolean;
  isOwner: boolean;
  canEdit: boolean;
  hasAccess: boolean;
  session: AnonymousSessionInfo | null;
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

export interface UpdatePadPayload {
  title?: string;
  editorMode?: EditorMode;
  visibility?: PadVisibility;
  password?: string;
  disablePassword?: boolean;
  collaborationEnabled?: boolean;
  linkAccessEnabled?: boolean;
  allowEditing?: boolean;
  autoSaveEnabled?: boolean;
  expiration?: PadExpirationOption;
  customExpiresAt?: string | null;
}

export type SaveStatus = 'saved' | 'saving' | 'reconnecting' | 'offline';

export interface CollaboratorPresence {
  clientId: number;
  name: string;
  color: string;
  isSelf: boolean;
  role?: SessionRole;
  canEdit?: boolean;
}

export type ThemePreference = 'light' | 'dark' | 'system';

export interface EditorPreferences {
  fontFamily: 'sans' | 'mono' | 'serif';
  fontSize: 'sm' | 'md' | 'lg' | 'xl';
  lineSpacing: 'compact' | 'comfortable' | 'relaxed';
  textWidth: 'narrow' | 'medium' | 'full';
  showWordCount: boolean;
  showCharCount: boolean;
  showLineNumbers: boolean;
  spellCheck: boolean;
  focusMode: boolean;
  showOnlineParticipants: boolean;
  showCollaboratorCursors: boolean;
  showCollaboratorNames: boolean;
  editorBackground: 'paper' | 'neutral' | 'slate';
  uiDensity: 'comfortable' | 'compact';
  theme: ThemePreference;
}

export const DEFAULT_EDITOR_PREFERENCES: EditorPreferences = {
  fontFamily: 'mono',
  fontSize: 'md',
  lineSpacing: 'comfortable',
  textWidth: 'medium',
  showWordCount: true,
  showCharCount: true,
  showLineNumbers: false,
  spellCheck: true,
  focusMode: false,
  showOnlineParticipants: true,
  showCollaboratorCursors: true,
  showCollaboratorNames: true,
  editorBackground: 'paper',
  uiDensity: 'comfortable',
  theme: 'system',
};
