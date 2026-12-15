import { Camera, Check, Clock, History, RotateCcw, X } from 'lucide-react';
import { createElement, useCallback, useEffect, useState, type ReactNode } from 'react';
import type { EditorMode, PadSnapshotItem } from '../../shared/types.ts';
import { createManualSnapshot, fetchSnapshots, restoreSnapshot } from '../lib/api.ts';

interface VersionHistoryDrawerProps {
  open: boolean;
  slug: string;
  editorMode: EditorMode;
  isOwner: boolean;
  onClose: () => void;
  onRestored: (snapshot: PadSnapshotItem) => void;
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
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  if (!ALLOWED_PREVIEW_TAGS.has(tag)) {
    return Array.from(el.childNodes).map((child, idx) => renderSafeNode(child, `${key}-${idx}`));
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
      // omit invalid href
    }
  }

  if (tag === 'br' || tag === 'hr') {
    return createElement(tag, props);
  }

  const children = Array.from(el.childNodes).map((child, idx) =>
    renderSafeNode(child, `${key}-${idx}`),
  );
  return createElement(tag, props, children);
}

function SafeRichPreview({ html, fallbackText }: { html: string; fallbackText: string }) {
  if (!html.trim()) {
    return (
      <p className="text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap">
        {fallbackText || 'Empty snapshot'}
      </p>
    );
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nodes = Array.from(doc.body.childNodes).map((node, i) => renderSafeNode(node, `root-${i}`));
  return <div className="openpad-prosemirror !min-h-0 text-sm">{nodes}</div>;
}

export function VersionHistoryDrawer({
  open,
  slug,
  editorMode,
  isOwner,
  onClose,
  onRestored,
}: VersionHistoryDrawerProps) {
  const [snapshots, setSnapshots] = useState<PadSnapshotItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [creatingCheckpoint, setCreatingCheckpoint] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshots = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchSnapshots(slug);
      setSnapshots(res.snapshots);
      if (res.snapshots.length > 0) {
        setSelectedId((prev) =>
          prev && res.snapshots.some((s) => s.id === prev) ? prev : res.snapshots[0].id,
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load version history.');
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => {
    if (open) {
      setConfirmRestoreId(null);
      loadSnapshots();
    }
  }, [open, loadSnapshots]);

  if (!open) return null;

  const selected = snapshots.find((s) => s.id === selectedId) || snapshots[0] || null;

  const handleSaveCheckpoint = async () => {
    setCreatingCheckpoint(true);
    setError(null);
    try {
      const res = await createManualSnapshot(slug, 'Manual checkpoint');
      setSnapshots((prev) => [res.snapshot, ...prev]);
      setSelectedId(res.snapshot.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save checkpoint.');
    } finally {
      setCreatingCheckpoint(false);
    }
  };

  const handleRestore = async (snapshot: PadSnapshotItem) => {
    setRestoringId(snapshot.id);
    setError(null);
    try {
      const res = await restoreSnapshot(slug, snapshot.id);
      setConfirmRestoreId(null);
      await loadSnapshots();
      onRestored(res.snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore snapshot.');
    } finally {
      setRestoringId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Version History"
    >
      <div className="w-full max-w-3xl h-full bg-white dark:bg-slate-900 border-l border-slate-200 dark:border-slate-800 shadow-xl flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <History className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Version History
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Immutable historical snapshots
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSaveCheckpoint}
              disabled={creatingCheckpoint}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{creatingCheckpoint ? 'Saving...' : 'Save Checkpoint'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close version history"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-5 mt-3 px-3.5 py-2 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300">
            {error}
          </div>
        )}

        {/* Body split: Snapshot List + Preview */}
        <div className="flex-1 min-h-0 grid md:grid-cols-12">
          {/* Snapshot List */}
          <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 overflow-y-auto max-h-60 md:max-h-none divide-y divide-slate-100 dark:divide-slate-800/70">
            {loading ? (
              <div className="p-4 space-y-3">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-14 rounded-lg bg-slate-100 dark:bg-slate-800 animate-pulse"
                  />
                ))}
              </div>
            ) : snapshots.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                No snapshots recorded yet.
              </div>
            ) : (
              snapshots.map((snap) => {
                const isSelected = selected?.id === snap.id;
                return (
                  <button
                    key={snap.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(snap.id);
                      setConfirmRestoreId(null);
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors ${
                      isSelected
                        ? 'bg-blue-50/80 dark:bg-blue-950/30'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white tabular-nums">
                        v{snap.version}
                      </span>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {new Date(snap.createdAt).toLocaleString()}
                      </span>
                    </div>
                    <p className="text-xs font-medium text-slate-700 dark:text-slate-300 mt-1 truncate">
                      {snap.summary}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 truncate">
                      {snap.contentText.replace(/\s+/g, ' ').trim() || 'Empty document'}
                    </p>
                  </button>
                );
              })
            )}
          </div>

          {/* Snapshot Preview */}
          <div className="md:col-span-7 flex flex-col min-h-0 bg-slate-50/40 dark:bg-[#0B0F17]">
            {selected ? (
              <>
                <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white tabular-nums">
                      Version {selected.version} · {selected.summary}
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      Captured {new Date(selected.createdAt).toLocaleString()}
                    </div>
                  </div>

                  {isOwner ? (
                    confirmRestoreId === selected.id ? (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleRestore(selected)}
                          disabled={restoringId === selected.id}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
                        >
                          <Check className="w-3.5 h-3.5" />
                          <span>
                            {restoringId === selected.id ? 'Restoring...' : 'Confirm Restore'}
                          </span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmRestoreId(null)}
                          className="px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmRestoreId(selected.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Restore Version</span>
                      </button>
                    )
                  ) : (
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Creator capability required to restore
                    </span>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto p-5">
                  {editorMode === 'PLAIN' ? (
                    <pre className="font-mono text-xs sm:text-sm leading-6 text-slate-800 dark:text-slate-200 whitespace-pre-wrap">
                      {selected.contentText || 'Empty snapshot'}
                    </pre>
                  ) : (
                    <SafeRichPreview
                      html={selected.contentHtml}
                      fallbackText={selected.contentText}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center p-6 text-xs text-slate-500 dark:text-slate-400">
                Select a snapshot to preview its contents.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
