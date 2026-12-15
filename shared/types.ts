export type EditorMode = 'PLAIN' | 'RICH';

export type PadVisibility = 'PRIVATE' | 'UNLISTED' | 'PUBLIC' | 'PASSWORD_PROTECTED';

export type PadExpirationOption = 'never' | '1d' | '7d' | '30d' | 'custom';

export type SessionRole = 'OWNER' | 'COLLABORATOR';

export interface PadMetadata {
  id: string;
  slug: string;
  title: string;
  editorMode: EditorMode;
  visibility: PadVisibility;
  collaborationEnabled: boolean;
  linkAccessEnabled: boolean;
  allowEditing: boolean;
  autoSaveEnabled: boolean;
  hasCollaboratorCode: boolean;
  hasPassword: boolean;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface AnonymousSessionInfo {
  id: string;
  padId: string;
  role: SessionRole;
  canEdit: boolean;
  displayName: string;
  color: string;
  expiresAt: string;
}

export interface SessionBootstrapResponse {
  authenticated: boolean;
  pad?: PadMetadata;
  session?: AnonymousSessionInfo;
}

export interface PadGetResponse {
  pad: PadMetadata;
  locked: boolean;
  requiresSecretCode: boolean;
  isOwner: boolean;
  canEdit: boolean;
  hasAccess: boolean;
  session?: AnonymousSessionInfo;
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
  editorMode?: EditorMode;
}

export interface CreatePadResponse {
  pad: PadMetadata;
  secretCode: string;
  session: AnonymousSessionInfo;
}

export interface EnterSecretCodeResponse {
  pad: PadMetadata;
  session: AnonymousSessionInfo;
  requiresPassword?: boolean;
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
  fontFamily: 'sans',
  fontSize: 'md',
  lineSpacing: 'comfortable',
  textWidth: 'medium',
  showWordCount: true,
  showCharCount: true,
  showLineNumbers: true,
  spellCheck: true,
  focusMode: false,
  showOnlineParticipants: true,
  showCollaboratorCursors: true,
  showCollaboratorNames: true,
  editorBackground: 'paper',
  uiDensity: 'comfortable',
  theme: 'system',
};
