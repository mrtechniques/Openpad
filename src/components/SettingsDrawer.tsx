import {
  AlertTriangle,
  Camera,
  Check,
  Clock,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  GitCompare,
  Globe,
  History,
  KeyRound,
  Link2,
  Lock,
  Monitor,
  Moon,
  Palette,
  RefreshCw,
  RotateCcw,
  Save,
  Share2,
  Shield,
  Sliders,
  Sun,
  Trash2,
  Type,
  Users,
  X,
} from 'lucide-react';
import { createElement, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  AnonymousSessionInfo,
  EditorMode,
  EditorPreferences,
  PadExpirationOption,
  PadMetadata,
  PadSnapshotItem,
  PadVisibility,
} from '../../shared/types.ts';
import {
  createManualSnapshot,
  deletePad,
  fetchSnapshots,
  forceSavePad,
  generateOwnerRecoveryKey,
  manageInviteLink,
  recoverPadOwnership,
  resetAnonymousSession,
  restoreSnapshot,
  updatePad,
  updateSessionPersona,
} from '../lib/api.ts';
import { exportAsMarkdown, exportAsPdf, exportAsTxt } from '../lib/export.ts';
import { COLLABORATOR_COLORS } from '../lib/yjs-provider.ts';

export type SettingsTabId =
  | 'general'
  | 'privacy'
  | 'editor'
  | 'collaboration'
  | 'sharing'
  | 'history'
  | 'export'
  | 'lifetime'
  | 'appearance'
  | 'danger';

interface SettingsDrawerProps {
  open: boolean;
  initialTab?: SettingsTabId;
  pad: PadMetadata;
  session: AnonymousSessionInfo | null;
  isOwner: boolean;
  canEdit: boolean;
  preferences: EditorPreferences;
  liveContent: { text: string; html: string };
  onClose: () => void;
  onPadUpdated: (pad: PadMetadata) => void;
  onOwnershipClaimed: (next: { pad: PadMetadata; session: AnonymousSessionInfo }) => void;
  onPersonaUpdated: (next: { displayName: string; color: string }) => void;
  onPreferencesChange: (next: EditorPreferences) => void;
  onDeleted: () => void;
}

const ALLOWED_PREVIEW_TAGS = new Set([
  'p',
  'br',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'h1',
  'h2',
  'h3',
  'h4',
  'ul',
  'ol',
  'li',
  'blockquote',
  'pre',
  'code',
  'a',
  'hr',
]);

function renderSafeNode(node: Node, key: string): ReactNode {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent;
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (!ALLOWED_PREVIEW_TAGS.has(tag)) {
    return Array.from(el.childNodes).map((c, idx) => renderSafeNode(c, `${key}-${idx}`));
  }
  const props: Record<string, unknown> = { key };
  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    try {
      const parsed = new URL(href, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        props.href = parsed.toString();
        props.target = '_blank';
        props.rel = 'noopener noreferrer nofollow';
      }
    } catch {
      // ignore invalid link
    }
  }
  if (tag === 'br' || tag === 'hr') return createElement(tag, props);
  return createElement(
    tag,
    props,
    Array.from(el.childNodes).map((c, idx) => renderSafeNode(c, `${key}-${idx}`)),
  );
}

function SafeRichPreview({ html, fallbackText }: { html: string; fallbackText: string }) {
  if (!html.trim()) {
    return (
      <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
        {fallbackText || 'Empty snapshot'}
      </p>
    );
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = Array.from(doc.body.childNodes).map((n, idx) => renderSafeNode(n, `s-${idx}`));
  return <div className="openpad-prosemirror !min-h-0 text-xs sm:text-sm">{nodes}</div>;
}

function computeLineDiff(snapshotText: string, currentText: string): Array<{
  type: 'same' | 'added' | 'removed';
  line: string;
}> {
  const oldLines = snapshotText.split('\n');
  const newLines = currentText.split('\n');
  const result: Array<{ type: 'same' | 'added' | 'removed'; line: string }> = [];
  const maxLen = Math.max(oldLines.length, newLines.length);

  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n && o !== undefined) {
      result.push({ type: 'same', line: o });
    } else {
      if (o !== undefined) result.push({ type: 'removed', line: o });
      if (n !== undefined) result.push({ type: 'added', line: n });
    }
  }
  return result;
}

function ToggleRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <div className="min-w-0">
        <div className="text-sm font-medium text-slate-900 dark:text-slate-100">{label}</div>
        {description && (
          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{description}</div>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-45 disabled:cursor-not-allowed ${
          checked ? 'bg-blue-600' : 'bg-slate-200 dark:bg-slate-700'
        }`}
      >
        <span
          className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </button>
    </div>
  );
}

export function SettingsDrawer({
  open,
  initialTab = 'general',
  pad,
  session,
  isOwner,
  canEdit,
  preferences,
  liveContent,
  onClose,
  onPadUpdated,
  onOwnershipClaimed,
  onPersonaUpdated,
  onPreferencesChange,
  onDeleted,
}: SettingsDrawerProps) {
  const [activeTab, setActiveTab] = useState<SettingsTabId>(initialTab);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // General state
  const [titleInput, setTitleInput] = useState(pad.title);
  const [savingTitle, setSavingTitle] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [generatedRecoveryKey, setGeneratedRecoveryKey] = useState<string | null>(null);
  const [generatingKey, setGeneratingKey] = useState(false);
  const [claimKeyInput, setClaimKeyInput] = useState('');
  const [claimingOwner, setClaimingOwner] = useState(false);
  const [resettingSession, setResettingSession] = useState(false);

  // Privacy state
  const [visibilityDraft, setVisibilityDraft] = useState<PadVisibility>(pad.visibility);
  const [passwordDraft, setPasswordDraft] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [savingPrivacy, setSavingPrivacy] = useState(false);

  // Sharing / Invite link state
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const [invitePermission, setInvitePermission] = useState<'READ' | 'EDIT'>('EDIT');
  const [managingInvite, setManagingInvite] = useState(false);

  // Persona state
  const [displayNameDraft, setDisplayNameDraft] = useState(session?.displayName || '');

  // Version History state
  const [snapshots, setSnapshots] = useState<PadSnapshotItem[]>([]);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<string | null>(null);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);
  const [compareMode, setCompareMode] = useState(false);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  // Lifetime state
  const [expirationDraft, setExpirationDraft] = useState<PadExpirationOption>('never');
  const [customDateDraft, setCustomDateDraft] = useState('');
  const [savingLifetime, setSavingLifetime] = useState(false);

  // Danger Zone state
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab);
    setError(null);
    setNotice(null);
    setConfirmDelete(false);
    setConfirmRestoreId(null);
  }, [open, initialTab]);

  useEffect(() => {
    setTitleInput(pad.title);
    setVisibilityDraft(pad.visibility);
  }, [pad]);

  useEffect(() => {
    if (session?.displayName) {
      setDisplayNameDraft(session.displayName);
    }
  }, [session?.displayName]);

  const loadSnapshots = useCallback(async () => {
    setLoadingSnapshots(true);
    try {
      const res = await fetchSnapshots(pad.id);
      setSnapshots(res.snapshots);
      if (res.snapshots.length > 0) {
        setSelectedSnapshotId((prev) =>
          prev && res.snapshots.some((s) => s.id === prev) ? prev : res.snapshots[0].id,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load snapshots.');
    } finally {
      setLoadingSnapshots(false);
    }
  }, [pad.id]);

  useEffect(() => {
    if (open && activeTab === 'history') {
      loadSnapshots();
    }
  }, [open, activeTab, loadSnapshots]);

  const copyText = async (value: string, key: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      // fallback ignored
    }
  };

  const flashNotice = (msg: string) => {
    setNotice(msg);
    setError(null);
    setTimeout(() => setNotice(null), 4000);
  };

  const selectedSnapshot =
    snapshots.find((s) => s.id === selectedSnapshotId) || snapshots[0] || null;

  const diffLines = useMemo(() => {
    if (!selectedSnapshot || !compareMode) return [];
    return computeLineDiff(selectedSnapshot.contentText, liveContent.text);
  }, [selectedSnapshot, compareMode, liveContent.text]);

  if (!open) return null;

  const navItems: Array<{ id: SettingsTabId; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: 'General', icon: <Sliders className="w-4 h-4" /> },
    { id: 'privacy', label: 'Privacy & Access', icon: <Shield className="w-4 h-4" /> },
    { id: 'editor', label: 'Editor', icon: <Type className="w-4 h-4" /> },
    { id: 'collaboration', label: 'Collaboration', icon: <Users className="w-4 h-4" /> },
    { id: 'sharing', label: 'Sharing', icon: <Share2 className="w-4 h-4" /> },
    { id: 'history', label: 'Version History', icon: <History className="w-4 h-4" /> },
    { id: 'export', label: 'Export', icon: <Download className="w-4 h-4" /> },
    { id: 'lifetime', label: 'Document Expiration', icon: <Clock className="w-4 h-4" /> },
    { id: 'appearance', label: 'Appearance', icon: <Palette className="w-4 h-4" /> },
    { id: 'danger', label: 'Danger Zone', icon: <Trash2 className="w-4 h-4" /> },
  ];

  const documentUrl = `${window.location.origin}${pad.displayPath}`;
  const inviteUrl = inviteToken ? `${documentUrl}?invite=${encodeURIComponent(inviteToken)}` : null;

  const handleRename = async () => {
    setSavingTitle(true);
    setError(null);
    try {
      const res = await updatePad(pad.id, { title: titleInput.trim() || pad.displayPath });
      onPadUpdated(res.pad);
      flashNotice('Document renamed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to rename document.');
    } finally {
      setSavingTitle(false);
    }
  };

  const handleGenerateRecoveryKey = async () => {
    setGeneratingKey(true);
    setError(null);
    try {
      const res = await generateOwnerRecoveryKey(pad.id);
      setGeneratedRecoveryKey(res.recoveryKey);
      onPadUpdated(res.pad);
      flashNotice('Owner Recovery Key generated. Save it safely — it will not be shown again.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate recovery key.');
    } finally {
      setGeneratingKey(false);
    }
  };

  const handleClaimOwnership = async () => {
    if (!claimKeyInput.trim()) return;
    setClaimingOwner(true);
    setError(null);
    try {
      const res = await recoverPadOwnership(pad.id, claimKeyInput);
      onOwnershipClaimed({ pad: res.pad, session: res.session });
      setClaimKeyInput('');
      flashNotice('Owner access restored for this browser.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid recovery key.');
    } finally {
      setClaimingOwner(false);
    }
  };

  const handleResetPersona = async () => {
    setResettingSession(true);
    setError(null);
    try {
      const res = await resetAnonymousSession();
      onPersonaUpdated({
        displayName: res.session.displayName,
        color: res.session.color,
      });
      setDisplayNameDraft(res.session.displayName);
      flashNotice(`New anonymous identity assigned: ${res.session.displayName}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reset session.');
    } finally {
      setResettingSession(false);
    }
  };

  const handleSavePrivacy = async () => {
    setError(null);
    if (visibilityDraft === 'PASSWORD_PROTECTED' && !pad.hasPassword && passwordDraft.length < 4) {
      setError('Enter a password of at least 4 characters to enable password protection.');
      return;
    }
    if (passwordDraft && passwordDraft.length < 4) {
      setError('Password must be at least 4 characters.');
      return;
    }

    setSavingPrivacy(true);
    try {
      const res = await updatePad(pad.id, {
        visibility: visibilityDraft,
        password: passwordDraft || undefined,
        disablePassword: visibilityDraft !== 'PASSWORD_PROTECTED',
      });
      onPadUpdated(res.pad);
      setPasswordDraft('');
      flashNotice('Privacy and access rules updated on the server.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update privacy settings.');
    } finally {
      setSavingPrivacy(false);
    }
  };

  const handleDisablePassword = async () => {
    setSavingPrivacy(true);
    setError(null);
    try {
      const res = await updatePad(pad.id, {
        visibility: 'UNLISTED',
        disablePassword: true,
      });
      onPadUpdated(res.pad);
      setVisibilityDraft('UNLISTED');
      setPasswordDraft('');
      flashNotice('Password protection disabled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to disable password protection.');
    } finally {
      setSavingPrivacy(false);
    }
  };

  const handleServerToggle = async (
    patch: Partial<{
      editorMode: EditorMode;
      collaborationEnabled: boolean;
      linkAccessEnabled: boolean;
      allowEditing: boolean;
      autoSaveEnabled: boolean;
    }>,
    successMessage: string,
  ) => {
    setError(null);
    try {
      const res = await updatePad(pad.id, patch);
      onPadUpdated(res.pad);
      flashNotice(successMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update setting.');
    }
  };

  const handleNativeShare = async () => {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: pad.title,
          url: documentUrl,
        });
        return;
      } catch {
        // user cancelled or unavailable, fallback to copy
      }
    }
    copyText(documentUrl, 'share-url');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="OpenPad Settings"
    >
      <div className="w-full max-w-4xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col">
        {/* Top Drawer Header */}
        <div className="flex items-center justify-between px-5 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">Settings</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              <span className="font-mono">{pad.displayPath}</span> ·{' '}
              {isOwner ? 'Owner session' : canEdit ? 'Collaborator' : 'Read-only'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body: Sidebar + Active Section */}
        <div className="flex-1 min-h-0 flex flex-col md:flex-row">
          <nav
            aria-label="Settings sections"
            className="md:w-60 shrink-0 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 p-2 sm:p-3 flex md:flex-col gap-1 overflow-x-auto md:overflow-y-auto"
          >
            {navItems.map((item) => {
              const isDanger = item.id === 'danger';
              const isActive = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveTab(item.id);
                    setError(null);
                  }}
                  className={`flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    isDanger ? 'md:mt-auto' : ''
                  } ${
                    isActive
                      ? isDanger
                        ? 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300'
                        : 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs border border-slate-200/80 dark:border-slate-700'
                      : isDanger
                        ? 'text-red-600 dark:text-red-400 hover:bg-red-50/70 dark:hover:bg-red-950/20'
                        : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/60 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Content Area */}
          <div className="flex-1 overflow-y-auto p-5 sm:p-7 space-y-6">
            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
              >
                {error}
              </div>
            )}

            {notice && (
              <div className="px-3.5 py-2.5 rounded-lg border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50 dark:bg-emerald-950/40 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>{notice}</span>
              </div>
            )}

            {/* 1. GENERAL SETTINGS */}
            {activeTab === 'general' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">General</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Document metadata, canonical URL path, anonymous session, and owner recovery.
                  </p>
                </div>

                <div className="space-y-2">
                  <label
                    htmlFor="general-title"
                    className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Document title
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="general-title"
                      type="text"
                      value={titleInput}
                      disabled={!isOwner}
                      onChange={(e) => setTitleInput(e.target.value)}
                      maxLength={120}
                      className="flex-1 px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 disabled:opacity-60 focus:outline-none focus:border-blue-600"
                    />
                    {isOwner && (
                      <button
                        type="button"
                        onClick={handleRename}
                        disabled={savingTitle}
                        className="px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 whitespace-nowrap"
                      >
                        {savingTitle ? 'Saving...' : 'Rename'}
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 text-xs">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">URL Path</span>
                    <span className="font-mono text-slate-800 dark:text-slate-200 mt-0.5 block break-all">
                      {pad.displayPath}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Document ID</span>
                    <span className="font-mono text-slate-800 dark:text-slate-200 mt-0.5 block break-all">
                      {pad.id}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Created</span>
                    <span className="text-slate-800 dark:text-slate-200 tabular-nums mt-0.5 block">
                      {new Date(pad.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">Last modified</span>
                    <span className="text-slate-800 dark:text-slate-200 tabular-nums mt-0.5 block">
                      {new Date(pad.updatedAt).toLocaleString()}
                    </span>
                  </div>
                </div>

                {/* Owner Recovery Key */}
                {isOwner ? (
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
                      <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                      <span>Owner Recovery Key</span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      Ownership is tied to your browser cookie. Generate a recovery key if you want
                      to reclaim owner controls from another browser or after clearing cookies.
                    </p>

                    {generatedRecoveryKey && (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={generatedRecoveryKey}
                          className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={() => copyText(generatedRecoveryKey, 'recovery-key')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                        >
                          {copiedKey === 'recovery-key' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedKey === 'recovery-key' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={handleGenerateRecoveryKey}
                      disabled={generatingKey}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>
                        {generatingKey
                          ? 'Generating...'
                          : pad.hasOwnerRecoveryKey
                            ? 'Rotate Recovery Key'
                            : 'Generate Recovery Key'}
                      </span>
                    </button>
                  </div>
                ) : (
                  pad.hasOwnerRecoveryKey && (
                    <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                      <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
                        <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                        <span>Claim Ownership</span>
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        If you created this document and lost your browser session, enter your
                        Owner Recovery Key to restore administrative controls.
                      </p>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={claimKeyInput}
                          onChange={(e) => setClaimKeyInput(e.target.value)}
                          placeholder="OPR-XXXXX-XXXXX-XXXXX"
                          className="flex-1 min-w-0 px-3 py-2 text-xs font-mono uppercase rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={handleClaimOwnership}
                          disabled={claimingOwner || !claimKeyInput.trim()}
                          className="px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                        >
                          {claimingOwner ? 'Verifying...' : 'Claim'}
                        </button>
                      </div>
                    </div>
                  )
                )}

                {/* Anonymous Session Identity Reset */}
                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Anonymous session identity
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Signed in anonymously as{' '}
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {session?.displayName || 'Guest'}
                      </span>
                      . Rotate to generate a new random persona.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleResetPersona}
                    disabled={resettingSession}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{resettingSession ? 'Rotating...' : 'New Identity'}</span>
                  </button>
                </div>
              </div>
            )}

            {/* 2. PRIVACY AND ACCESS SETTINGS */}
            {activeTab === 'privacy' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Privacy &amp; Access
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Control who can open <span className="font-mono">{pad.displayPath}</span>.
                    Changes enforce immediately on REST APIs and WebSocket rooms.
                  </p>
                </div>

                <div className="grid sm:grid-cols-2 gap-3">
                  {(
                    [
                      {
                        mode: 'UNLISTED',
                        title: 'Unlisted',
                        desc: 'Default URL-based access. Anyone with this exact URL path can open and collaborate.',
                        icon: <Link2 className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
                      },
                      {
                        mode: 'PUBLIC',
                        title: 'Public',
                        desc: 'Openly accessible via this URL path according to your editing permissions.',
                        icon: <Globe className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
                      },
                      {
                        mode: 'PRIVATE',
                        title: 'Private',
                        desc: 'Restricted strictly to the document owner and explicit invite links.',
                        icon: <KeyRound className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
                      },
                      {
                        mode: 'PASSWORD_PROTECTED',
                        title: 'Password Protected',
                        desc: 'Requires an Argon2id-verified password before granting access to the URL.',
                        icon: <Lock className="w-4 h-4 text-blue-600 dark:text-blue-400" />,
                      },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.mode}
                      type="button"
                      disabled={!isOwner}
                      onClick={() => setVisibilityDraft(item.mode)}
                      className={`text-left p-4 rounded-xl border transition-colors disabled:opacity-60 ${
                        visibilityDraft === item.mode
                          ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center gap-2 mb-1.5">
                        {item.icon}
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">
                          {item.title}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                        {item.desc}
                      </p>
                    </button>
                  ))}
                </div>

                {visibilityDraft === 'PUBLIC' && (
                  <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
                    Public mode allows anyone visiting <span className="font-mono">{pad.displayPath}</span>{' '}
                    to view its contents. Owner administrative controls remain protected by your
                    owner cookie.
                  </div>
                )}

                {visibilityDraft === 'PASSWORD_PROTECTED' && isOwner && (
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                    <label
                      htmlFor="privacy-password-input"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      {pad.hasPassword
                        ? 'Change password (leave blank to keep existing)'
                        : 'Set document password'}
                    </label>
                    <div className="relative">
                      <input
                        id="privacy-password-input"
                        type={showPassword ? 'text' : 'password'}
                        value={passwordDraft}
                        onChange={(e) => setPasswordDraft(e.target.value)}
                        placeholder={
                          pad.hasPassword ? 'Enter new password' : 'Minimum 4 characters'
                        }
                        className="w-full px-3 py-2 pr-10 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                      >
                        {showPassword ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                    {pad.hasPassword && (
                      <button
                        type="button"
                        onClick={handleDisablePassword}
                        disabled={savingPrivacy}
                        className="text-xs text-red-600 dark:text-red-400 hover:underline"
                      >
                        Disable password protection
                      </button>
                    )}
                  </div>
                )}

                {isOwner && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleSavePrivacy}
                      disabled={savingPrivacy}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                    >
                      {savingPrivacy ? 'Applying...' : 'Save Privacy Settings'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 3. EDITOR SETTINGS */}
            {activeTab === 'editor' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Editor Settings
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Switch between Plain Text and Rich Text while preserving content, and tune
                    writing ergonomics.
                  </p>
                </div>

                {isOwner && (
                  <div className="space-y-2">
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Editor mode
                    </span>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() =>
                          handleServerToggle({ editorMode: 'PLAIN' }, 'Switched to Plain Text mode.')
                        }
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          pad.editorMode === 'PLAIN'
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          Plain Text
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Dontpad-style clean writing
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleServerToggle({ editorMode: 'RICH' }, 'Switched to Rich Text mode.')
                        }
                        className={`p-3 rounded-lg border text-left transition-colors ${
                          pad.editorMode === 'RICH'
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30'
                            : 'border-slate-200 dark:border-slate-800'
                        }`}
                      >
                        <div className="text-xs font-semibold text-slate-900 dark:text-white">
                          Rich Text
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                          Headings, lists, links &amp; code
                        </div>
                      </button>
                    </div>
                  </div>
                )}

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="pref-font-family"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Font family
                    </label>
                    <select
                      id="pref-font-family"
                      value={preferences.fontFamily}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          fontFamily: e.target.value as EditorPreferences['fontFamily'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="mono">Monospace (JetBrains Mono)</option>
                      <option value="sans">Clean Sans (Plus Jakarta Sans)</option>
                      <option value="serif">Editorial Serif</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="pref-font-size"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Font size
                    </label>
                    <select
                      id="pref-font-size"
                      value={preferences.fontSize}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          fontSize: e.target.value as EditorPreferences['fontSize'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="sm">Small (14px)</option>
                      <option value="md">Medium (16px)</option>
                      <option value="lg">Large (18px)</option>
                      <option value="xl">Extra Large (20px)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="pref-line-spacing"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Line spacing
                    </label>
                    <select
                      id="pref-line-spacing"
                      value={preferences.lineSpacing}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          lineSpacing: e.target.value as EditorPreferences['lineSpacing'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="compact">Compact</option>
                      <option value="comfortable">Comfortable</option>
                      <option value="relaxed">Relaxed</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="pref-text-width"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Text width
                    </label>
                    <select
                      id="pref-text-width"
                      value={preferences.textWidth}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          textWidth: e.target.value as EditorPreferences['textWidth'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="narrow">Narrow measure (65ch)</option>
                      <option value="medium">Standard measure</option>
                      <option value="full">Full screen width</option>
                    </select>
                  </div>
                </div>

                <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800">
                  <ToggleRow
                    label="Show word count"
                    checked={preferences.showWordCount}
                    onChange={(v) => onPreferencesChange({ ...preferences, showWordCount: v })}
                  />
                  <ToggleRow
                    label="Show character count"
                    checked={preferences.showCharCount}
                    onChange={(v) => onPreferencesChange({ ...preferences, showCharCount: v })}
                  />
                  {pad.editorMode === 'PLAIN' && (
                    <ToggleRow
                      label="Show line numbers"
                      description="Display line numbers along the left gutter in plain-text mode."
                      checked={preferences.showLineNumbers}
                      onChange={(v) => onPreferencesChange({ ...preferences, showLineNumbers: v })}
                    />
                  )}
                  <ToggleRow
                    label="Spell-check"
                    checked={preferences.spellCheck}
                    onChange={(v) => onPreferencesChange({ ...preferences, spellCheck: v })}
                  />
                  {isOwner && (
                    <ToggleRow
                      label="Auto-save"
                      description="Automatically persist edits and snapshots in real time."
                      checked={pad.autoSaveEnabled}
                      onChange={(v) =>
                        handleServerToggle(
                          { autoSaveEnabled: v },
                          v ? 'Auto-save enabled.' : 'Auto-save paused. Use Save Now to persist.',
                        )
                      }
                    />
                  )}
                  <ToggleRow
                    label="Focus mode"
                    description="Minimize header distractions while writing."
                    checked={preferences.focusMode}
                    onChange={(v) => onPreferencesChange({ ...preferences, focusMode: v })}
                  />
                </div>

                {!pad.autoSaveEnabled && canEdit && (
                  <button
                    type="button"
                    onClick={async () => {
                      await forceSavePad(pad.id);
                      flashNotice('Document saved.');
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save Now</span>
                  </button>
                )}
              </div>
            )}

            {/* 4. COLLABORATION SETTINGS */}
            {activeTab === 'collaboration' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Collaboration
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Manage multi-user permissions, cursors, and anonymous participant identity.
                  </p>
                </div>

                {isOwner && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800">
                    <ToggleRow
                      label="Enable real-time collaboration"
                      description="Allow other authorized participants to connect and sync simultaneously."
                      checked={pad.collaborationEnabled}
                      onChange={(v) =>
                        handleServerToggle(
                          { collaborationEnabled: v },
                          v ? 'Collaboration enabled.' : 'Collaboration disabled for non-owners.',
                        )
                      }
                    />
                    <ToggleRow
                      label="Allow collaborator editing"
                      description="When turned off, visitors have read-only access enforced by the server."
                      checked={pad.allowEditing}
                      onChange={(v) =>
                        handleServerToggle(
                          { allowEditing: v },
                          v ? 'Visitors can now edit.' : 'Visitors set to read-only mode.',
                        )
                      }
                    />
                  </div>
                )}

                <div className="divide-y divide-slate-100 dark:divide-slate-800 border-b border-slate-100 dark:border-slate-800">
                  <ToggleRow
                    label="Show online participants"
                    checked={preferences.showOnlineParticipants}
                    onChange={(v) =>
                      onPreferencesChange({ ...preferences, showOnlineParticipants: v })
                    }
                  />
                  <ToggleRow
                    label="Show collaborator cursors"
                    checked={preferences.showCollaboratorCursors}
                    onChange={(v) =>
                      onPreferencesChange({ ...preferences, showCollaboratorCursors: v })
                    }
                  />
                  <ToggleRow
                    label="Show collaborator names"
                    checked={preferences.showCollaboratorNames}
                    onChange={(v) =>
                      onPreferencesChange({ ...preferences, showCollaboratorNames: v })
                    }
                  />
                </div>

                {/* Participant Identity & Color */}
                <div className="space-y-4">
                  <div>
                    <label
                      htmlFor="collab-display-name"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Your anonymous display name
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        id="collab-display-name"
                        type="text"
                        value={displayNameDraft}
                        onChange={(e) => setDisplayNameDraft(e.target.value)}
                        maxLength={32}
                        className="flex-1 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          const clean = displayNameDraft.trim();
                          if (!clean) return;
                          const color = session?.color || COLLABORATOR_COLORS[0];
                          try {
                            await updateSessionPersona({ displayName: clean });
                          } catch {
                            // still update local awareness
                          }
                          onPersonaUpdated({ displayName: clean, color });
                          flashNotice('Participant identity updated.');
                        }}
                        className="px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        Update
                      </button>
                    </div>
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                      Participant color
                    </span>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {COLLABORATOR_COLORS.map((c) => {
                        const selected = session?.color === c;
                        return (
                          <button
                            key={c}
                            type="button"
                            aria-label={`Select color ${c}`}
                            onClick={async () => {
                              const name = session?.displayName || displayNameDraft || 'Guest';
                              try {
                                await updateSessionPersona({ color: c });
                              } catch {
                                // ignore
                              }
                              onPersonaUpdated({ displayName: name, color: c });
                            }}
                            className={`w-7 h-7 rounded-full border-2 transition-transform ${
                              selected
                                ? 'border-slate-900 dark:border-white scale-110'
                                : 'border-transparent hover:scale-105'
                            }`}
                            style={{ backgroundColor: c }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 5. SHARING SETTINGS */}
            {activeTab === 'sharing' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">Sharing</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Share this document URL with collaborators. Links never grant owner controls.
                  </p>
                </div>

                {/* Document URL */}
                <div className="space-y-2">
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Document URL
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      readOnly
                      value={documentUrl}
                      onClick={(e) => e.currentTarget.select()}
                      className="flex-1 min-w-[200px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      onClick={() => copyText(documentUrl, 'share-url')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                    >
                      {copiedKey === 'share-url' ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedKey === 'share-url' ? 'Copied' : 'Copy URL'}</span>
                    </button>
                    {typeof navigator !== 'undefined' && typeof navigator.share === 'function' && (
                      <button
                        type="button"
                        onClick={handleNativeShare}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Share2 className="w-3.5 h-3.5" />
                        <span>Share</span>
                      </button>
                    )}
                  </div>
                </div>

                {isOwner && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-b border-slate-100 dark:border-slate-800">
                    <ToggleRow
                      label="Enable link-based access"
                      description={
                        pad.visibility === 'PRIVATE'
                          ? 'Document is Private. Switch to Unlisted, Public, or Password Protected in Privacy & Access for open links.'
                          : 'Allow visitors opening this URL to access the document.'
                      }
                      checked={pad.linkAccessEnabled && pad.visibility !== 'PRIVATE'}
                      disabled={pad.visibility === 'PRIVATE'}
                      onChange={(v) =>
                        handleServerToggle(
                          { linkAccessEnabled: v },
                          v ? 'Link-based access enabled.' : 'Link-based access disabled.',
                        )
                      }
                    />
                    <ToggleRow
                      label="Allow editing via link"
                      description="Turn off to restrict visitors to read-only access."
                      checked={pad.allowEditing}
                      onChange={(v) =>
                        handleServerToggle(
                          { allowEditing: v },
                          v ? 'Visitors can edit.' : 'Visitors set to read-only.',
                        )
                      }
                    />
                  </div>
                )}

                {/* Invite Links (for Private documents or controlled permissions) */}
                {isOwner && (
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="text-sm font-medium text-slate-900 dark:text-white">
                      Private Invite Link
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Generate a temporary invite link with explicit Read or Edit access — ideal when
                      the document is set to Private.
                    </p>

                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Invite permission"
                        value={invitePermission}
                        onChange={(e) => setInvitePermission(e.target.value as 'READ' | 'EDIT')}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="EDIT">Can Edit</option>
                        <option value="READ">Read Only</option>
                      </select>

                      <button
                        type="button"
                        disabled={managingInvite}
                        onClick={async () => {
                          setManagingInvite(true);
                          try {
                            const res = await manageInviteLink(pad.id, 'generate', invitePermission);
                            setInviteToken(res.inviteToken);
                            flashNotice('Invite link generated (valid for 7 days).');
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Failed.');
                          } finally {
                            setManagingInvite(false);
                          }
                        }}
                        className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        Generate Invite Link
                      </button>

                      <button
                        type="button"
                        disabled={managingInvite}
                        onClick={async () => {
                          setManagingInvite(true);
                          try {
                            await manageInviteLink(pad.id, 'revoke');
                            setInviteToken(null);
                            flashNotice('All invite links revoked.');
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Failed.');
                          } finally {
                            setManagingInvite(false);
                          }
                        }}
                        className="px-3 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:underline"
                      >
                        Revoke All Invites
                      </button>
                    </div>

                    {inviteUrl && (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          readOnly
                          value={inviteUrl}
                          className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                        />
                        <button
                          type="button"
                          onClick={() => copyText(inviteUrl, 'invite-url')}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
                        >
                          {copiedKey === 'invite-url' ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          <span>{copiedKey === 'invite-url' ? 'Copied' : 'Copy'}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* 6. VERSION HISTORY */}
            {activeTab === 'history' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      Version History
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Restoring creates a new snapshot so previous history stays intact.
                    </p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const res = await createManualSnapshot(pad.id, 'Manual checkpoint');
                          setSnapshots((prev) => [res.snapshot, ...prev]);
                          setSelectedSnapshotId(res.snapshot.id);
                          flashNotice(`Saved snapshot v${res.snapshot.version}.`);
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Unable to save snapshot.');
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      <Camera className="w-3.5 h-3.5" />
                      <span>Save Checkpoint</span>
                    </button>
                  )}
                </div>

                <div className="grid sm:grid-cols-12 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden min-h-[340px]">
                  <div className="sm:col-span-5 border-b sm:border-b-0 sm:border-r border-slate-200 dark:border-slate-800 max-h-60 sm:max-h-[420px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {loadingSnapshots ? (
                      <div className="p-4 text-xs text-slate-400">Loading snapshots...</div>
                    ) : snapshots.length === 0 ? (
                      <div className="p-4 text-xs text-slate-400">No snapshots yet.</div>
                    ) : (
                      snapshots.map((snap) => (
                        <button
                          key={snap.id}
                          type="button"
                          onClick={() => {
                            setSelectedSnapshotId(snap.id);
                            setConfirmRestoreId(null);
                          }}
                          className={`w-full text-left p-3 transition-colors ${
                            selectedSnapshot?.id === snap.id
                              ? 'bg-blue-50/80 dark:bg-blue-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-semibold tabular-nums">
                              v{snap.version}
                            </span>
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              {new Date(snap.createdAt).toLocaleTimeString()}
                            </span>
                          </div>
                          <div className="text-xs text-slate-700 dark:text-slate-300 truncate mt-0.5">
                            {snap.summary}
                          </div>
                        </button>
                      ))
                    )}
                  </div>

                  <div className="sm:col-span-7 flex flex-col bg-slate-50/40 dark:bg-slate-950/30">
                    {selectedSnapshot ? (
                      <>
                        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setCompareMode((v) => !v)}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                              compareMode
                                ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            <GitCompare className="w-3.5 h-3.5" />
                            <span>{compareMode ? 'Viewing Diff' : 'Compare with Current'}</span>
                          </button>

                          {isOwner &&
                            (confirmRestoreId === selectedSnapshot.id ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={restoring}
                                  onClick={async () => {
                                    setRestoring(true);
                                    try {
                                      const res = await restoreSnapshot(
                                        pad.id,
                                        selectedSnapshot.id,
                                      );
                                      setConfirmRestoreId(null);
                                      await loadSnapshots();
                                      flashNotice(
                                        `Restored v${selectedSnapshot.version} as v${res.snapshot.version}.`,
                                      );
                                    } catch (err) {
                                      setError(
                                        err instanceof Error ? err.message : 'Restore failed.',
                                      );
                                    } finally {
                                      setRestoring(false);
                                    }
                                  }}
                                  className="px-2.5 py-1 text-xs font-medium rounded-md bg-blue-600 text-white"
                                >
                                  {restoring ? 'Restoring...' : 'Confirm'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(null)}
                                  className="px-2 py-1 text-xs text-slate-500"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmRestoreId(selectedSnapshot.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Restore</span>
                              </button>
                            ))}
                        </div>

                        <div className="p-4 overflow-y-auto max-h-80">
                          {compareMode ? (
                            <div className="font-mono text-xs space-y-0.5">
                              {diffLines.map((entry, idx) => (
                                <div
                                  key={idx}
                                  className={`px-2 py-0.5 rounded whitespace-pre-wrap ${
                                    entry.type === 'added'
                                      ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200'
                                      : entry.type === 'removed'
                                        ? 'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                                        : 'text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  {entry.type === 'added'
                                    ? `+ ${entry.line}`
                                    : entry.type === 'removed'
                                      ? `- ${entry.line}`
                                      : `  ${entry.line}`}
                                </div>
                              ))}
                            </div>
                          ) : pad.editorMode === 'PLAIN' ? (
                            <pre className="font-mono text-xs leading-6 text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                              {selectedSnapshot.contentText || 'Empty snapshot'}
                            </pre>
                          ) : (
                            <SafeRichPreview
                              html={selectedSnapshot.contentHtml}
                              fallbackText={selectedSnapshot.contentText}
                            />
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="p-6 text-xs text-slate-400">Select a snapshot to inspect.</div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* 7. EXPORT AND DOWNLOAD */}
            {activeTab === 'export' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Export &amp; Download
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Download a portable copy of your document preserving headings, lists, and code
                    blocks.
                  </p>
                </div>

                <div className="grid sm:grid-cols-3 gap-3">
                  <button
                    type="button"
                    onClick={() => exportAsTxt(pad.title, liveContent.text)}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1.5 transition-colors"
                  >
                    <FileText className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      Plain Text (.txt)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Universal unformatted text
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      exportAsMarkdown(
                        pad.title,
                        pad.editorMode,
                        liveContent.text,
                        liveContent.html,
                      )
                    }
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1.5 transition-colors"
                  >
                    <Download className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      Markdown (.md)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Headings, links &amp; fenced code
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      exportAsPdf(pad.title, pad.editorMode, liveContent.text, liveContent.html)
                    }
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-blue-600 text-left space-y-1.5 transition-colors"
                  >
                    <Download className="w-5 h-5 text-blue-600 dark:text-blue-400" />
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">
                      PDF Document (.pdf)
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Formatted printable document
                    </div>
                  </button>
                </div>
              </div>
            )}

            {/* 8. DOCUMENT EXPIRATION */}
            {activeTab === 'lifetime' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Document Expiration
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Expired documents and all associated snapshots are automatically purged by the
                    server.
                  </p>
                </div>

                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">Current expiration: </span>
                  <span className="font-semibold text-slate-900 dark:text-white tabular-nums">
                    {pad.expiresAt ? new Date(pad.expiresAt).toLocaleString() : 'Never expire'}
                  </span>
                </div>

                {pad.expiresAt && (
                  <div className="p-3.5 rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
                    This document is scheduled to expire permanently on{' '}
                    <span className="font-semibold tabular-nums">
                      {new Date(pad.expiresAt).toLocaleString()}
                    </span>
                    . Export a backup if you want to keep its contents after expiration.
                  </div>
                )}

                {isOwner && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                      {(
                        [
                          { id: 'never', label: 'Never expire' },
                          { id: '1d', label: 'After 1 day' },
                          { id: '7d', label: 'After 7 days' },
                          { id: '30d', label: 'After 30 days' },
                          { id: 'custom', label: 'Custom date' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setExpirationDraft(opt.id)}
                          className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors ${
                            expirationDraft === opt.id
                              ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                              : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {expirationDraft === 'custom' && (
                      <div>
                        <label
                          htmlFor="custom-expiry-input"
                          className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                        >
                          Custom expiration date &amp; time
                        </label>
                        <input
                          id="custom-expiry-input"
                          type="datetime-local"
                          value={customDateDraft}
                          onChange={(e) => setCustomDateDraft(e.target.value)}
                          className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={savingLifetime}
                      onClick={async () => {
                        setSavingLifetime(true);
                        setError(null);
                        try {
                          const customIso =
                            expirationDraft === 'custom' && customDateDraft
                              ? new Date(customDateDraft).toISOString()
                              : null;
                          const res = await updatePad(pad.id, {
                            expiration: expirationDraft,
                            customExpiresAt: customIso,
                          });
                          onPadUpdated(res.pad);
                          flashNotice('Document expiration updated.');
                        } catch (err) {
                          setError(
                            err instanceof Error ? err.message : 'Unable to update expiration.',
                          );
                        } finally {
                          setSavingLifetime(false);
                        }
                      }}
                      className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                    >
                      {savingLifetime ? 'Updating...' : 'Apply Expiration Rule'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* 9. APPEARANCE */}
            {activeTab === 'appearance' && (
              <div className="space-y-6">
                <div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Appearance
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Personalize theme, canvas surface, font scale, and spacing.
                  </p>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Theme
                  </span>
                  <div className="grid grid-cols-3 gap-2.5">
                    {(
                      [
                        { id: 'light', label: 'Light', icon: <Sun className="w-4 h-4" /> },
                        { id: 'dark', label: 'Dark', icon: <Moon className="w-4 h-4" /> },
                        { id: 'system', label: 'System', icon: <Monitor className="w-4 h-4" /> },
                      ] as const
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => onPreferencesChange({ ...preferences, theme: t.id })}
                        className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-lg border text-xs font-medium transition-colors ${
                          preferences.theme === t.id
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {t.icon}
                        <span>{t.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid sm:grid-cols-2 gap-4">
                  <div>
                    <label
                      htmlFor="app-font-size"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Font size
                    </label>
                    <select
                      id="app-font-size"
                      value={preferences.fontSize}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          fontSize: e.target.value as EditorPreferences['fontSize'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="sm">Small</option>
                      <option value="md">Medium</option>
                      <option value="lg">Large</option>
                      <option value="xl">Extra Large</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="app-editor-bg"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5"
                    >
                      Editor background
                    </label>
                    <select
                      id="app-editor-bg"
                      value={preferences.editorBackground}
                      onChange={(e) =>
                        onPreferencesChange({
                          ...preferences,
                          editorBackground: e.target.value as EditorPreferences['editorBackground'],
                        })
                      }
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    >
                      <option value="paper">Clean Paper</option>
                      <option value="neutral">Soft Neutral</option>
                      <option value="slate">Warm Slate</option>
                    </select>
                  </div>
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-2">
                    Spacing density
                  </span>
                  <div className="grid grid-cols-2 gap-2.5">
                    {(['comfortable', 'compact'] as const).map((density) => (
                      <button
                        key={density}
                        type="button"
                        onClick={() => onPreferencesChange({ ...preferences, uiDensity: density })}
                        className={`py-2 px-3 rounded-lg border text-xs font-medium capitalize ${
                          preferences.uiDensity === density
                            ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-blue-700 dark:text-blue-300'
                            : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {density}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 10. DANGER ZONE */}
            {activeTab === 'danger' && (
              <div className="space-y-5">
                <div>
                  <h3 className="text-base font-semibold text-red-600 dark:text-red-400">
                    Danger Zone
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Permanent, irreversible actions on this document.
                  </p>
                </div>

                {!isOwner ? (
                  <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                    Only the document owner can delete this document permanently.
                  </div>
                ) : !confirmDelete ? (
                  <div className="p-4 rounded-xl border border-red-200 dark:border-red-900/60 flex items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-medium text-slate-900 dark:text-white">
                        Delete document permanently
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Deletes <span className="font-mono">{pad.displayPath}</span>, all snapshots,
                        and active sessions.
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Document</span>
                    </button>
                  </div>
                ) : (
                  <div className="p-4 rounded-xl border border-red-200 dark:border-red-900/60 bg-red-50/80 dark:bg-red-950/30 space-y-3">
                    <div className="flex items-start gap-2.5 text-xs text-red-800 dark:text-red-200">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>
                        Confirm permanent deletion of <span className="font-mono">{pad.displayPath}</span>.
                        All snapshots and edits will be erased immediately.
                      </span>
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(false)}
                        className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={deleting}
                        onClick={async () => {
                          setDeleting(true);
                          try {
                            await deletePad(pad.id);
                            onDeleted();
                          } catch (err) {
                            setError(
                              err instanceof Error ? err.message : 'Unable to delete document.',
                            );
                            setDeleting(false);
                          }
                        }}
                        className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
                      >
                        {deleting ? 'Deleting...' : 'Confirm Permanent Delete'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
