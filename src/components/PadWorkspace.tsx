import {
  AlertCircle,
  Check,
  CheckCircle2,
  CloudOff,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Settings,
  Share2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  AnonymousSessionInfo,
  CollaboratorPresence,
  EditorPreferences,
  PadMetadata,
  SaveStatus,
} from '../../shared/types.ts';
import {
  forceSavePad,
  recoverPadOwnership,
  resolvePadByPath,
  unlockPad,
  updatePad,
} from '../lib/api.ts';
import { loadEditorPreferences, saveEditorPreferences } from '../lib/preferences.ts';
import { SocketIOYjsProvider } from '../lib/yjs-provider.ts';
import { Logo } from './Logo.tsx';
import { PlainTextEditor } from './PlainTextEditor.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';
import { SettingsDrawer, type SettingsTabId } from './SettingsDrawer.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';

interface PadWorkspaceProps {
  canonicalPath: string;
  displayPath: string;
  inviteToken?: string;
  onNavigate: (nextPath: string) => void;
}

export function PadWorkspace({
  canonicalPath,
  displayPath,
  inviteToken,
  onNavigate,
}: PadWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pad, setPad] = useState<PadMetadata | null>(null);
  const [session, setSession] = useState<AnonymousSessionInfo | null>(null);
  const [locked, setLocked] = useState(false);
  const [requiresOwnerAuth, setRequiresOwnerAuth] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [canEdit, setCanEdit] = useState(true);

  // Password gate
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Owner Recovery Key gate
  const [showRecoveryForm, setShowRecoveryForm] = useState(false);
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [recovering, setRecovering] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  // Real-time collaboration
  const [provider, setProvider] = useState<SocketIOYjsProvider | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [participants, setParticipants] = useState<CollaboratorPresence[]>([]);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Live content for exports / diffs
  const [liveContent, setLiveContent] = useState<{ text: string; html: string }>({
    text: '',
    html: '',
  });
  const latestContentRef = useRef<{ text: string; html: string }>({ text: '', html: '' });

  // UI state
  const [preferences, setPreferences] = useState<EditorPreferences>(() => loadEditorPreferences());
  const [showPresenceMenu, setShowPresenceMenu] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('general');
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const resolveDocument = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await resolvePadByPath(displayPath, inviteToken);
      setPad(res.pad);
      setTitleDraft(res.pad.title);
      setLocked(res.locked);
      setRequiresOwnerAuth(res.requiresOwnerAuth);
      setIsOwner(res.isOwner);
      setCanEdit(res.canEdit);
      if (res.session) setSession(res.session);

      if (inviteToken && window.location.search) {
        window.history.replaceState({}, '', res.pad.displayPath);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to open document.');
    } finally {
      setLoading(false);
    }
  }, [displayPath, inviteToken]);

  useEffect(() => {
    resolveDocument();
  }, [resolveDocument]);

  // Connect SocketIOYjsProvider when authorized
  useEffect(() => {
    if (!pad || locked || requiresOwnerAuth) {
      setProvider(null);
      return;
    }

    const instance = new SocketIOYjsProvider(
      pad.canonicalPath,
      {
        onStatusChange: (next) => setSaveStatus(next),
        onPresenceChange: (peers) => setParticipants(peers),
        onMetadataUpdated: (updated) => {
          setPad(updated);
          setTitleDraft(updated.title);
          if (!isOwner) {
            setCanEdit(updated.allowEditing);
          }
        },
        onPermissionChange: (perms) => {
          setIsOwner(perms.isOwner);
          setCanEdit(perms.canEdit);
        },
        onPadRestored: ({ version, restoredFromVersion }) => {
          setBannerNotice(`Restored from v${restoredFromVersion} (saved as v${version}).`);
          setTimeout(() => setBannerNotice(null), 5000);
        },
        onAccessRevoked: (msg) => {
          setBannerNotice(msg);
          setRequiresOwnerAuth(true);
        },
        onPadDeleted: () => {
          setBannerNotice('This document was deleted by its owner. Opening a fresh workspace...');
          resolveDocument();
        },
        onError: (msg) => {
          setBannerNotice(msg);
        },
      },
      session
        ? {
            name: session.displayName,
            color: session.color,
            role: session.role,
            canEdit,
          }
        : undefined,
    );

    setProvider(instance);
    return () => {
      instance.destroy();
      setProvider(null);
      setParticipants([]);
    };
  }, [pad?.id, pad?.canonicalPath, locked, requiresOwnerAuth]);

  useEffect(() => {
    const closeMenus = () => setShowPresenceMenu(false);
    window.addEventListener('click', closeMenus);
    return () => window.removeEventListener('click', closeMenus);
  }, []);

  const handlePreferencesChange = (next: EditorPreferences) => {
    setPreferences(next);
    saveEditorPreferences(next);
  };

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    if (!pad) return;
    setUnlockError(null);
    setUnlocking(true);
    try {
      const res = await unlockPad(pad.id, unlockPassword);
      setPad(res.pad);
      setTitleDraft(res.pad.title);
      setIsOwner(res.isOwner);
      setCanEdit(res.canEdit);
      if (res.session) setSession(res.session);
      setLocked(false);
      setUnlockPassword('');
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : 'Incorrect password.');
    } finally {
      setUnlocking(false);
    }
  };

  const handleRecoverOwnership = async (e: FormEvent) => {
    e.preventDefault();
    if (!pad) return;
    setRecoveryError(null);
    setRecovering(true);
    try {
      const res = await recoverPadOwnership(pad.id, recoveryKeyInput);
      setPad(res.pad);
      setTitleDraft(res.pad.title);
      setIsOwner(res.isOwner);
      setCanEdit(res.canEdit);
      setSession(res.session);
      setLocked(false);
      setRequiresOwnerAuth(false);
      setRecoveryKeyInput('');
      setShowRecoveryForm(false);
      setBannerNotice('Ownership restored for this browser.');
      setTimeout(() => setBannerNotice(null), 4000);
    } catch (err) {
      setRecoveryError(err instanceof Error ? err.message : 'Invalid recovery key.');
    } finally {
      setRecovering(false);
    }
  };

  const handleSaveShortcut = useCallback(async () => {
    if (!pad || !canEdit) return;
    setSaveStatus('saving');
    try {
      await forceSavePad(pad.id);
      setSaveStatus('saved');
    } catch {
      // keep existing status
    }
  }, [pad, canEdit]);

  const commitTitleRename = async () => {
    setEditingTitle(false);
    if (!pad || !isOwner) return;
    const clean = titleDraft.trim();
    if (!clean || clean === pad.title) {
      setTitleDraft(pad.title);
      return;
    }
    try {
      const res = await updatePad(pad.id, { title: clean });
      setPad(res.pad);
      setTitleDraft(res.pad.title);
    } catch (err) {
      setTitleDraft(pad.title);
      setBannerNotice(err instanceof Error ? err.message : 'Unable to rename document.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-blue-600 dark:text-blue-400" />
      </div>
    );
  }

  if (error || !pad) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 text-center space-y-4">
          <AlertCircle className="w-7 h-7 text-slate-400 mx-auto" />
          <h1 className="text-base font-semibold">Document unavailable</h1>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            {error || 'This document could not be loaded.'}
          </p>
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            Open Root Document (/)
          </button>
        </div>
      </div>
    );
  }

  if (requiresOwnerAuth) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="flex justify-between items-center px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="flex items-center gap-2 text-sm font-semibold"
          >
            <Logo className="w-5 h-5" />
            <span>OpenPad</span>
          </button>
          <ThemeToggle />
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 space-y-4">
            <Lock className="w-6 h-6 text-blue-600 dark:text-blue-400" />
            <div>
              <h1 className="text-base font-semibold">This document is private</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
                Access to <span className="font-mono">{pad.displayPath}</span> is restricted by its
                owner. Open an invite link or reclaim ownership using a recovery key.
              </p>
            </div>

            {pad.hasOwnerRecoveryKey && (
              <>
                {!showRecoveryForm ? (
                  <button
                    type="button"
                    onClick={() => setShowRecoveryForm(true)}
                    className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>Recover Owner Access</span>
                  </button>
                ) : (
                  <form onSubmit={handleRecoverOwnership} className="space-y-3 pt-1">
                    {recoveryError && (
                      <div
                        role="alert"
                        className="px-3 py-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
                      >
                        {recoveryError}
                      </div>
                    )}
                    <input
                      type="text"
                      value={recoveryKeyInput}
                      onChange={(e) => setRecoveryKeyInput(e.target.value)}
                      placeholder="OPR-XXXXX-XXXXX-XXXXX"
                      required
                      className="w-full px-3 py-2 text-xs font-mono uppercase rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="submit"
                      disabled={recovering}
                      className="w-full py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                    >
                      {recovering ? 'Verifying...' : 'Verify Recovery Key'}
                    </button>
                  </form>
                )}
              </>
            )}

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="w-full py-2.5 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white"
            >
              Open Root Document (/)
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (locked) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="flex justify-between items-center px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => onNavigate('/')}
            className="flex items-center gap-2 text-sm font-semibold"
          >
            <Logo className="w-5 h-5" />
            <span>OpenPad</span>
          </button>
          <ThemeToggle />
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 space-y-4">
            <form onSubmit={handleUnlock} className="space-y-4">
              <Lock className="w-6 h-6 text-blue-600 dark:text-blue-400" />
              <div>
                <div className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                  {pad.displayPath}
                </div>
                <h1 className="text-base font-semibold truncate mt-0.5">{pad.title}</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Enter the document password to unlock this space.
                </p>
              </div>
              {unlockError && (
                <div
                  role="alert"
                  className="px-3 py-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
                >
                  {unlockError}
                </div>
              )}
              <input
                type="password"
                value={unlockPassword}
                onChange={(e) => setUnlockPassword(e.target.value)}
                placeholder="Password"
                autoFocus
                required
                className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600"
              />
              <button
                type="submit"
                disabled={unlocking}
                className="w-full py-2.5 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
              >
                {unlocking ? 'Verifying...' : 'Open Document'}
              </button>
            </form>

            {pad.hasOwnerRecoveryKey && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                {!showRecoveryForm ? (
                  <button
                    type="button"
                    onClick={() => setShowRecoveryForm(true)}
                    className="text-xs text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white"
                  >
                    Owner? Recover access with Recovery Key
                  </button>
                ) : (
                  <form onSubmit={handleRecoverOwnership} className="space-y-2.5">
                    {recoveryError && (
                      <div className="text-xs text-red-600 dark:text-red-400">{recoveryError}</div>
                    )}
                    <input
                      type="text"
                      value={recoveryKeyInput}
                      onChange={(e) => setRecoveryKeyInput(e.target.value)}
                      placeholder="OPR-XXXXX-XXXXX-XXXXX"
                      required
                      className="w-full px-3 py-2 text-xs font-mono uppercase rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="submit"
                      disabled={recovering}
                      className="w-full py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800"
                    >
                      {recovering ? 'Verifying...' : 'Verify Recovery Key'}
                    </button>
                  </form>
                )}
              </div>
            )}
          </div>
        </main>
      </div>
    );
  }

  const renderSaveIndicator = () => {
    switch (saveStatus) {
      case 'saving':
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400" />
            <span className="hidden sm:inline">Saving...</span>
          </span>
        );
      case 'reconnecting':
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-amber-700 dark:text-amber-400 whitespace-nowrap">
            <RefreshCw className="w-3.5 h-3.5 animate-spin" />
            <span className="hidden sm:inline">Reconnecting</span>
          </span>
        );
      case 'offline':
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-red-600 dark:text-red-400 whitespace-nowrap">
            <CloudOff className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Offline</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden sm:inline">Saved</span>
          </span>
        );
    }
  };

  const openSettings = (tab: SettingsTabId = 'general') => {
    setSettingsTab(tab);
    setLiveContent(latestContentRef.current);
    setSettingsOpen(true);
  };

  const hasCustomTitle =
    pad.title !== pad.displayPath && !(pad.canonicalPath === 'root' && pad.title === 'OpenPad');

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Minimal Editor Header */}
      <header
        className={`sticky top-0 z-30 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/95 dark:bg-[#0B0F17]/95 backdrop-blur-md transition-opacity ${
          preferences.focusMode ? 'opacity-35 hover:opacity-100 focus-within:opacity-100' : ''
        }`}
      >
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-13 flex items-center justify-between gap-3">
          {/* Left: OpenPad logo + Canonical Path + Optional Title */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => onNavigate('/')}
              title="Open root pad (/)"
              className="flex items-center gap-2 text-sm font-bold tracking-tight text-slate-900 dark:text-white shrink-0"
            >
              <Logo className="w-5 h-5" />
              <span className="hidden sm:inline">OpenPad</span>
            </button>

            <span className="font-mono text-xs text-slate-500 dark:text-slate-400 truncate max-w-[140px] sm:max-w-[240px]">
              {pad.displayPath}
            </span>

            {hasCustomTitle && !editingTitle && (
              <span className="text-slate-300 dark:text-slate-700 select-none" aria-hidden="true">
                ·
              </span>
            )}

            {editingTitle && isOwner ? (
              <input
                type="text"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitleRename}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitTitleRename();
                  if (e.key === 'Escape') {
                    setTitleDraft(pad.title);
                    setEditingTitle(false);
                  }
                }}
                autoFocus
                maxLength={120}
                className="px-2 py-0.5 text-sm font-medium rounded border border-blue-600 bg-white dark:bg-slate-900 focus:outline-none min-w-[100px] max-w-[220px]"
              />
            ) : hasCustomTitle ? (
              <button
                type="button"
                onClick={() => {
                  if (isOwner) setEditingTitle(true);
                }}
                title={isOwner ? 'Click to rename' : pad.title}
                className={`text-sm font-medium text-slate-700 dark:text-slate-200 truncate max-w-[120px] sm:max-w-[220px] text-left ${
                  isOwner ? 'hover:text-slate-900 dark:hover:text-white cursor-text' : 'cursor-default'
                }`}
              >
                {pad.title}
              </button>
            ) : null}
          </div>

          {/* Right: Save Status, Online Participants, Share, Settings Gear, Theme Toggle */}
          <div className="flex items-center gap-2 shrink-0">
            <div className="px-1.5">{renderSaveIndicator()}</div>

            {preferences.showOnlineParticipants && pad.collaborationEnabled && (
              <div className="relative">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowPresenceMenu((v) => !v);
                  }}
                  aria-label="Online participants"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums whitespace-nowrap"
                >
                  <Users className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>{participants.length}</span>
                </button>

                {showPresenceMenu && (
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className="absolute right-0 mt-2 w-56 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-3 z-40"
                  >
                    <div className="text-xs font-semibold text-slate-900 dark:text-white pb-2 border-b border-slate-100 dark:border-slate-800">
                      Online ({participants.length})
                    </div>
                    <ul className="mt-2 space-y-2 max-h-52 overflow-y-auto">
                      {participants.map((peer) => (
                        <li key={peer.clientId} className="flex items-center gap-2 text-xs">
                          <span
                            className="w-2.5 h-2.5 rounded-full shrink-0"
                            style={{ backgroundColor: peer.color }}
                          />
                          <span className="truncate text-slate-700 dark:text-slate-200">
                            {preferences.showCollaboratorNames ? peer.name : 'Anonymous'}
                          </span>
                          {peer.isSelf && (
                            <span className="text-[11px] text-slate-400 ml-auto">You</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => openSettings('sharing')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>

            <button
              type="button"
              onClick={() => openSettings('general')}
              title="Settings"
              aria-label="Open Settings"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Settings className="w-4 h-4" />
            </button>

            <ThemeToggle />
          </div>
        </div>
      </header>

      {bannerNotice && (
        <div className="px-4 pt-2">
          <div className="max-w-4xl mx-auto flex items-center justify-between gap-2 px-3.5 py-2 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 text-xs text-blue-800 dark:text-blue-200">
            <span className="inline-flex items-center gap-2">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{bannerNotice}</span>
            </span>
            <button
              type="button"
              onClick={() => setBannerNotice(null)}
              className="text-blue-600 dark:text-blue-300 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Distraction-free Full-Screen Writing Area */}
      <main className="flex-1 flex flex-col min-h-0">
        {provider ? (
          pad.editorMode === 'PLAIN' ? (
            <PlainTextEditor
              provider={provider}
              canEdit={canEdit}
              preferences={preferences}
              onContentChange={(text) => {
                latestContentRef.current = { text, html: '' };
              }}
              onSaveShortcut={handleSaveShortcut}
            />
          ) : (
            <RichTextEditor
              provider={provider}
              canEdit={canEdit}
              preferences={preferences}
              onContentChange={({ text, html }) => {
                latestContentRef.current = { text, html };
              }}
            />
          )
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <Loader2 className="w-5 h-5 animate-spin text-slate-400" />
          </div>
        )}
      </main>

      <SettingsDrawer
        open={settingsOpen}
        initialTab={settingsTab}
        pad={pad}
        session={session}
        isOwner={isOwner}
        canEdit={canEdit}
        preferences={preferences}
        liveContent={liveContent}
        onClose={() => setSettingsOpen(false)}
        onPadUpdated={(updated) => {
          setPad(updated);
          setTitleDraft(updated.title);
          if (!isOwner) setCanEdit(updated.allowEditing);
        }}
        onOwnershipClaimed={(next) => {
          setPad(next.pad);
          setTitleDraft(next.pad.title);
          setIsOwner(true);
          setCanEdit(true);
          setSession(next.session);
        }}
        onPersonaUpdated={({ displayName, color }) => {
          setSession((prev) => (prev ? { ...prev, displayName, color } : prev));
          provider?.updateIdentity({ name: displayName, color });
        }}
        onPreferencesChange={handlePreferencesChange}
        onDeleted={() => {
          setSettingsOpen(false);
          resolveDocument();
        }}
      />
    </div>
  );
}
