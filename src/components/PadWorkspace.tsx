import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  CloudOff,
  Download,
  History,
  Loader2,
  Lock,
  RefreshCw,
  Settings,
  Share2,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  CollaboratorPresence,
  PadMetadata,
  SaveStatus,
} from '../../shared/types.ts';
import { fetchPad, unlockPad, updatePad } from '../lib/api.ts';
import { exportAsMarkdown, exportAsPdf, exportAsTxt } from '../lib/export.ts';
import { SocketIOYjsProvider } from '../lib/yjs-provider.ts';
import { Logo } from './Logo.tsx';
import { PadSettingsModal } from './PadSettingsModal.tsx';
import { PlainTextEditor } from './PlainTextEditor.tsx';
import { RichTextEditor } from './RichTextEditor.tsx';
import { ShareModal } from './ShareModal.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';
import { VersionHistoryDrawer } from './VersionHistoryDrawer.tsx';

interface PadWorkspaceProps {
  slug: string;
  onNavigateHome: () => void;
}

export function PadWorkspace({ slug, onNavigateHome }: PadWorkspaceProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pad, setPad] = useState<PadMetadata | null>(null);
  const [locked, setLocked] = useState(false);
  const [isOwner, setIsOwner] = useState(false);
  const [deletedNotice, setDeletedNotice] = useState(false);

  // Password gate state
  const [unlockPassword, setUnlockPassword] = useState('');
  const [unlocking, setUnlocking] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Live collaboration state
  const [provider, setProvider] = useState<SocketIOYjsProvider | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saving');
  const [participants, setParticipants] = useState<CollaboratorPresence[]>([]);
  const [bannerNotice, setBannerNotice] = useState<string | null>(null);

  // Live content snapshot for exports
  const latestContentRef = useRef<{ text: string; html: string }>({ text: '', html: '' });

  // Header popovers & modals
  const [showPresenceMenu, setShowPresenceMenu] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);

  // Inline title rename for owner
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const loadPadMetadata = useCallback(async () => {
    setLoading(true);
    setError(null);
    setDeletedNotice(false);
    try {
      const res = await fetchPad(slug);
      setPad(res.pad);
      setTitleDraft(res.pad.title);
      setLocked(res.locked);
      setIsOwner(res.isOwner);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load pad.');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    loadPadMetadata();
  }, [loadPadMetadata]);

  // Connect real-time Yjs Socket.IO provider once pad is loaded and unlocked
  useEffect(() => {
    if (!pad || locked || deletedNotice) {
      setProvider(null);
      return;
    }

    const instance = new SocketIOYjsProvider(pad.slug, {
      onStatusChange: (next) => setSaveStatus(next),
      onPresenceChange: (peers) => setParticipants(peers),
      onMetadataUpdated: (updatedPad) => {
        setPad(updatedPad);
        setTitleDraft(updatedPad.title);
      },
      onPadRestored: ({ version, restoredFromVersion }) => {
        setBannerNotice(`Document restored from v${restoredFromVersion} (saved as v${version}).`);
        setTimeout(() => setBannerNotice(null), 5000);
      },
      onPadDeleted: () => {
        setDeletedNotice(true);
      },
      onError: (msg) => {
        setBannerNotice(msg);
      },
    });

    setProvider(instance);
    return () => {
      instance.destroy();
      setProvider(null);
      setParticipants([]);
    };
  }, [pad?.slug, pad?.id, locked, deletedNotice]);

  // Close menus on outside click
  useEffect(() => {
    const closeMenus = () => {
      setShowPresenceMenu(false);
      setShowExportMenu(false);
    };
    window.addEventListener('click', closeMenus);
    return () => window.removeEventListener('click', closeMenus);
  }, []);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setUnlockError(null);
    setUnlocking(true);
    try {
      const res = await unlockPad(slug, unlockPassword);
      setPad(res.pad);
      setTitleDraft(res.pad.title);
      setIsOwner(res.isOwner);
      setLocked(false);
      setUnlockPassword('');
    } catch (err) {
      setUnlockError(err instanceof Error ? err.message : 'Incorrect password.');
    } finally {
      setUnlocking(false);
    }
  };

  const commitTitleRename = async () => {
    setEditingTitle(false);
    if (!pad || !isOwner) return;
    const clean = titleDraft.trim();
    if (!clean || clean === pad.title) {
      setTitleDraft(pad.title);
      return;
    }
    try {
      const res = await updatePad(pad.slug, { title: clean });
      setPad(res.pad);
      setTitleDraft(res.pad.title);
    } catch (err) {
      setTitleDraft(pad.title);
      setBannerNotice(err instanceof Error ? err.message : 'Unable to rename pad.');
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] flex flex-col">
        <div className="h-14 border-b border-slate-200 dark:border-slate-800 px-6 flex items-center justify-between">
          <div className="h-5 w-36 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
          <div className="h-8 w-44 rounded bg-slate-100 dark:bg-slate-800 animate-pulse" />
        </div>
        <div className="max-w-5xl w-full mx-auto p-6 flex-1">
          <div className="h-[460px] rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 animate-pulse" />
        </div>
      </div>
    );
  }

  if (deletedNotice || error || !pad) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="h-14 border-b border-slate-200 dark:border-slate-800 px-5 sm:px-8 flex items-center justify-between">
          <button
            type="button"
            onClick={onNavigateHome}
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <Logo className="w-5 h-5" />
            <span>OpenPad</span>
          </button>
          <ThemeToggle />
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-md w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 text-center space-y-4">
            <div className="w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center mx-auto text-slate-500">
              <AlertCircle className="w-5 h-5" />
            </div>
            <h1 className="text-lg font-semibold">
              {deletedNotice ? 'This pad was deleted' : 'Pad unavailable'}
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {deletedNotice
                ? 'The creator permanently removed this pad and ended the collaborative session.'
                : error || 'This pad link is invalid or has expired.'}
            </p>
            <button
              type="button"
              onClick={onNavigateHome}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              Return to OpenPad Home
            </button>
          </div>
        </main>
      </div>
    );
  }

  if (locked) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="h-14 border-b border-slate-200 dark:border-slate-800 px-5 sm:px-8 flex items-center justify-between">
          <button
            type="button"
            onClick={onNavigateHome}
            className="flex items-center gap-2 text-base font-bold tracking-tight"
          >
            <Logo className="w-5 h-5" />
            <span>OpenPad</span>
          </button>
          <ThemeToggle />
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <form
            onSubmit={handleUnlock}
            className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 space-y-4"
          >
            <div className="w-10 h-10 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-semibold truncate">{pad.title}</h1>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                This pad is password protected. Enter the access password to collaborate.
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
              placeholder="Enter password"
              autoFocus
              required
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600"
            />
            <button
              type="submit"
              disabled={unlocking}
              className="w-full py-2.5 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
            >
              {unlocking ? 'Verifying...' : 'Unlock Pad'}
            </button>
          </form>
        </main>
      </div>
    );
  }

  const renderSaveIndicator = () => {
    switch (saveStatus) {
      case 'saving':
        return (
          <span className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300 whitespace-nowrap">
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

  return (
    <div className="min-h-screen flex flex-col bg-slate-50/40 dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Editor Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-[#0B0F17]/95 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-3">
          {/* Left: Logo + Document Title */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onNavigateHome}
              title="OpenPad Home"
              className="flex items-center gap-2 text-base font-bold tracking-tight text-slate-900 dark:text-white shrink-0"
            >
              <Logo className="w-5 h-5" />
              <span className="hidden md:inline">OpenPad</span>
            </button>

            <span className="text-slate-300 dark:text-slate-700 select-none" aria-hidden="true">
              /
            </span>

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
                className="px-2 py-1 text-sm font-semibold rounded border border-blue-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none min-w-[120px] max-w-[240px]"
              />
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (isOwner) setEditingTitle(true);
                }}
                title={isOwner ? 'Click to rename pad' : pad.title}
                className={`text-sm font-semibold text-slate-900 dark:text-white truncate max-w-[150px] sm:max-w-[260px] text-left ${
                  isOwner ? 'hover:underline underline-offset-4 cursor-text' : 'cursor-default'
                }`}
              >
                {pad.title}
              </button>
            )}

            <span className="hidden lg:inline text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap">
              · {pad.editorMode === 'PLAIN' ? 'Plain Text' : 'Rich Text'}
            </span>
          </div>

          {/* Right: Status, Online Users, History, Export, Share, Settings, Theme */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="px-2 py-1">{renderSaveIndicator()}</div>

            {/* Online Users Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowExportMenu(false);
                  setShowPresenceMenu((v) => !v);
                }}
                aria-label="Active participants"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 tabular-nums whitespace-nowrap"
              >
                <Users className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                <span>{participants.length}</span>
              </button>

              {showPresenceMenu && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 mt-2 w-60 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg p-3 z-40"
                >
                  <div className="text-xs font-semibold text-slate-900 dark:text-white pb-2 border-b border-slate-100 dark:border-slate-800">
                    Active collaborators ({participants.length})
                  </div>
                  <ul className="mt-2 space-y-2 max-h-56 overflow-y-auto">
                    {participants.map((peer) => (
                      <li key={peer.clientId} className="flex items-center gap-2.5 text-xs">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: peer.color }}
                        />
                        <span className="text-slate-700 dark:text-slate-200 truncate">
                          {peer.name}
                        </span>
                        {peer.isSelf && (
                          <span className="text-[11px] text-slate-400 dark:text-slate-500 ml-auto">
                            You
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* Version History */}
            <button
              type="button"
              onClick={() => setShowHistoryDrawer(true)}
              title="Version History"
              aria-label="Version History"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <History className="w-3.5 h-3.5" />
              <span className="hidden md:inline">History</span>
            </button>

            {/* Export Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowPresenceMenu(false);
                  setShowExportMenu((v) => !v);
                }}
                aria-label="Export document"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Export</span>
                <ChevronDown className="w-3 h-3 text-slate-400" />
              </button>

              {showExportMenu && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="absolute right-0 mt-2 w-48 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg py-1.5 z-40"
                >
                  <button
                    type="button"
                    onClick={() => {
                      exportAsTxt(pad.title, latestContentRef.current.text);
                      setShowExportMenu(false);
                    }}
                    className="w-full text-left px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Plain Text (.txt)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportAsMarkdown(
                        pad.title,
                        pad.editorMode,
                        latestContentRef.current.text,
                        latestContentRef.current.html,
                      );
                      setShowExportMenu(false);
                    }}
                    className="w-full text-left px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    Markdown (.md)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      exportAsPdf(
                        pad.title,
                        pad.editorMode,
                        latestContentRef.current.text,
                        latestContentRef.current.html,
                      );
                      setShowExportMenu(false);
                    }}
                    className="w-full text-left px-3.5 py-2 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    PDF Document (.pdf)
                  </button>
                </div>
              )}
            </div>

            {/* Share */}
            <button
              type="button"
              onClick={() => setShowShareModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Share</span>
            </button>

            {/* Settings */}
            <button
              type="button"
              onClick={() => setShowSettingsModal(true)}
              title="Pad Settings"
              aria-label="Pad Settings"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Settings className="w-4 h-4" />
            </button>

            <ThemeToggle />
          </div>
        </div>
      </header>

      {bannerNotice && (
        <div className="max-w-5xl w-full mx-auto px-4 pt-3">
          <div className="flex items-center justify-between gap-2 px-4 py-2 rounded-lg border border-blue-200 dark:border-blue-900/60 bg-blue-50 dark:bg-blue-950/40 text-xs text-blue-800 dark:text-blue-200">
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

      {/* Main Editor Canvas */}
      <main className="flex-1 flex flex-col max-w-5xl w-full mx-auto px-3 sm:px-6 py-4 sm:py-6 min-h-0">
        {provider ? (
          pad.editorMode === 'PLAIN' ? (
            <PlainTextEditor
              provider={provider}
              participants={participants}
              onContentChange={(text) => {
                latestContentRef.current = { text, html: '' };
              }}
            />
          ) : (
            <RichTextEditor
              provider={provider}
              onContentChange={({ text, html }) => {
                latestContentRef.current = { text, html };
              }}
            />
          )
        ) : (
          <div className="flex-1 min-h-[460px] rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] animate-pulse" />
        )}
      </main>

      <ShareModal
        open={showShareModal}
        pad={pad}
        onClose={() => setShowShareModal(false)}
      />

      <PadSettingsModal
        open={showSettingsModal}
        pad={pad}
        isOwner={isOwner}
        onClose={() => setShowSettingsModal(false)}
        onUpdated={(updated) => {
          setPad(updated);
          setTitleDraft(updated.title);
          setBannerNotice('Pad settings updated.');
          setTimeout(() => setBannerNotice(null), 4000);
        }}
        onDeleted={() => {
          setShowSettingsModal(false);
          onNavigateHome();
        }}
      />

      <VersionHistoryDrawer
        open={showHistoryDrawer}
        slug={pad.slug}
        editorMode={pad.editorMode}
        isOwner={isOwner}
        onClose={() => setShowHistoryDrawer(false)}
        onRestored={() => {
          setShowHistoryDrawer(false);
        }}
      />
    </div>
  );
}
