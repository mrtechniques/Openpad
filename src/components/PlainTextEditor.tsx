import { ChevronDown, ChevronUp, Hash, Replace, Search, Undo2, Redo2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { CollaboratorPresence } from '../../shared/types.ts';
import type { SocketIOYjsProvider } from '../lib/yjs-provider.ts';

interface PlainTextEditorProps {
  provider: SocketIOYjsProvider;
  participants: CollaboratorPresence[];
  onContentChange?: (text: string) => void;
}

function applyMinimalDiff(yText: Y.Text, nextValue: string): void {
  const prevValue = yText.toString();
  if (prevValue === nextValue) return;

  let start = 0;
  const minLen = Math.min(prevValue.length, nextValue.length);
  while (start < minLen && prevValue[start] === nextValue[start]) {
    start++;
  }

  let prevEnd = prevValue.length;
  let nextEnd = nextValue.length;
  while (
    prevEnd > start &&
    nextEnd > start &&
    prevValue[prevEnd - 1] === nextValue[nextEnd - 1]
  ) {
    prevEnd--;
    nextEnd--;
  }

  const deleteCount = prevEnd - start;
  const insertText = nextValue.slice(start, nextEnd);

  if (deleteCount > 0) {
    yText.delete(start, deleteCount);
  }
  if (insertText.length > 0) {
    yText.insert(start, insertText);
  }
}

function adjustCursorForDelta(
  pos: number,
  delta: Array<{ retain?: number; insert?: unknown; delete?: number }>,
): number {
  let cursor = pos;
  let index = 0;
  for (const op of delta) {
    if (op.retain) {
      index += op.retain;
    } else if (typeof op.insert === 'string') {
      if (index <= cursor) {
        cursor += op.insert.length;
      }
      index += op.insert.length;
    } else if (op.delete) {
      if (index < cursor) {
        const deletedBefore = Math.min(op.delete, cursor - index);
        cursor -= deletedBefore;
      }
    }
  }
  return Math.max(0, cursor);
}

export function PlainTextEditor({
  provider,
  participants,
  onContentChange,
}: PlainTextEditorProps) {
  const [text, setText] = useState<string>(() => provider.doc.getText('plain').toString());
  const [showLineNumbers, setShowLineNumbers] = useState(true);
  const [showFindReplace, setShowFindReplace] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeMatchIndex, setActiveMatchIndex] = useState(0);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const undoManagerRef = useRef<Y.UndoManager | null>(null);

  useEffect(() => {
    const yText = provider.doc.getText('plain');
    const undoManager = new Y.UndoManager(yText, {
      trackedOrigins: new Set(['local-plain']),
    });
    undoManagerRef.current = undoManager;

    const updateUndoState = () => {
      setCanUndo(undoManager.undoStack.length > 0);
      setCanRedo(undoManager.redoStack.length > 0);
    };
    undoManager.on('stack-item-added', updateUndoState);
    undoManager.on('stack-item-popped', updateUndoState);

    const initial = yText.toString();
    setText(initial);
    onContentChange?.(initial);

    const observer = (event: Y.YTextEvent, transaction: Y.Transaction) => {
      const updated = yText.toString();
      setText(updated);
      onContentChange?.(updated);

      if (transaction.origin !== 'local-plain' && textareaRef.current) {
        const el = textareaRef.current;
        const oldStart = el.selectionStart;
        const oldEnd = el.selectionEnd;
        const wasFocused = document.activeElement === el;
        requestAnimationFrame(() => {
          if (!textareaRef.current || !wasFocused) return;
          const nextStart = Math.min(
            updated.length,
            adjustCursorForDelta(oldStart, event.delta),
          );
          const nextEnd = Math.min(updated.length, adjustCursorForDelta(oldEnd, event.delta));
          textareaRef.current.setSelectionRange(nextStart, nextEnd);
        });
      }
    };

    yText.observe(observer);
    return () => {
      yText.unobserve(observer);
      undoManager.off('stack-item-added', updateUndoState);
      undoManager.off('stack-item-popped', updateUndoState);
      undoManager.destroy();
      undoManagerRef.current = null;
    };
  }, [provider, onContentChange]);

  const handleChange = (nextValue: string) => {
    const yText = provider.doc.getText('plain');
    provider.doc.transact(() => {
      applyMinimalDiff(yText, nextValue);
    }, 'local-plain');
  };

  const handleCursorMove = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    const pos = el.selectionStart || 0;
    const before = el.value.slice(0, pos);
    const lines = before.split('\n');
    const line = lines.length;
    const column = lines[lines.length - 1].length + 1;
    const selectionLength = Math.abs((el.selectionEnd || 0) - pos);
    provider.updatePlainCursor({ line, column, selectionLength });
  }, [provider]);

  const matches = useMemo(() => {
    if (!findQuery) return [];
    const indices: number[] = [];
    const lowerText = text.toLowerCase();
    const lowerQuery = findQuery.toLowerCase();
    let idx = lowerText.indexOf(lowerQuery);
    while (idx !== -1) {
      indices.push(idx);
      idx = lowerText.indexOf(lowerQuery, idx + lowerQuery.length);
      if (indices.length >= 500) break;
    }
    return indices;
  }, [text, findQuery]);

  const jumpToMatch = (index: number) => {
    if (matches.length === 0 || !textareaRef.current) return;
    const safeIdx = ((index % matches.length) + matches.length) % matches.length;
    setActiveMatchIndex(safeIdx);
    const pos = matches[safeIdx];
    textareaRef.current.focus();
    textareaRef.current.setSelectionRange(pos, pos + findQuery.length);
  };

  const handleReplaceCurrent = () => {
    if (matches.length === 0 || !findQuery) return;
    const safeIdx = Math.min(activeMatchIndex, matches.length - 1);
    const pos = matches[safeIdx];
    const yText = provider.doc.getText('plain');
    provider.doc.transact(() => {
      yText.delete(pos, findQuery.length);
      yText.insert(pos, replaceQuery);
    }, 'local-plain');
  };

  const handleReplaceAll = () => {
    if (matches.length === 0 || !findQuery) return;
    const yText = provider.doc.getText('plain');
    provider.doc.transact(() => {
      // Replace from back to front so earlier indices stay valid
      for (let i = matches.length - 1; i >= 0; i--) {
        const pos = matches[i];
        yText.delete(pos, findQuery.length);
        yText.insert(pos, replaceQuery);
      }
    }, 'local-plain');
    setActiveMatchIndex(0);
  };

  const stats = useMemo(() => {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    const lines = text.split('\n').length;
    return { words, chars, lines };
  }, [text]);

  const remoteCursors = useMemo(
    () => participants.filter((p) => !p.isSelf && p.cursor?.line),
    [participants],
  );

  const lineCount = Math.max(1, text.split('\n').length);

  return (
    <div className="flex flex-col flex-1 min-h-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] overflow-hidden">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80">
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => undoManagerRef.current?.undo()}
            disabled={!canUndo}
            title="Undo"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Undo</span>
          </button>

          <button
            type="button"
            onClick={() => undoManagerRef.current?.redo()}
            disabled={!canRedo}
            title="Redo"
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md text-slate-700 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap"
          >
            <Redo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Redo</span>
          </button>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1" aria-hidden="true" />

          <button
            type="button"
            onClick={() => setShowLineNumbers((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              showLineNumbers
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <Hash className="w-3.5 h-3.5" />
            <span>Lines</span>
          </button>

          <button
            type="button"
            onClick={() => setShowFindReplace((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              showFindReplace
                ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            <span>Find &amp; Replace</span>
          </button>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>{stats.lines} lines</span>
          <span aria-hidden="true">·</span>
          <span>{stats.words} words</span>
          <span aria-hidden="true">·</span>
          <span>{stats.chars} chars</span>
        </div>
      </div>

      {/* Find & Replace Drawer */}
      {showFindReplace && (
        <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
            <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={findQuery}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setActiveMatchIndex(0);
              }}
              placeholder="Find text..."
              className="w-full px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
              {matches.length > 0 ? `${Math.min(activeMatchIndex + 1, matches.length)}/${matches.length}` : '0'}
            </span>
            <button
              type="button"
              onClick={() => jumpToMatch(activeMatchIndex - 1)}
              disabled={matches.length === 0}
              aria-label="Previous match"
              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => jumpToMatch(activeMatchIndex + 1)}
              disabled={matches.length === 0}
              aria-label="Next match"
              className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              <ChevronDown className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-1 min-w-[180px]">
            <Replace className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={replaceQuery}
              onChange={(e) => setReplaceQuery(e.target.value)}
              placeholder="Replace with..."
              className="w-full px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
            />
            <button
              type="button"
              onClick={handleReplaceCurrent}
              disabled={matches.length === 0}
              className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
            >
              Replace
            </button>
            <button
              type="button"
              onClick={handleReplaceAll}
              disabled={matches.length === 0}
              className="px-2.5 py-1 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-40 whitespace-nowrap"
            >
              All
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShowFindReplace(false)}
            aria-label="Close find and replace"
            className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Remote Collaborator Cursors Strip */}
      {remoteCursors.length > 0 && (
        <div className="px-4 py-1.5 border-b border-slate-100 dark:border-slate-800/80 bg-slate-50/40 dark:bg-slate-900/40 flex flex-wrap items-center gap-4 text-xs text-slate-500 dark:text-slate-400">
          {remoteCursors.map((peer) => (
            <span key={peer.clientId} className="inline-flex items-center gap-1.5 tabular-nums">
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{ backgroundColor: peer.color }}
              />
              <span className="font-medium text-slate-700 dark:text-slate-200">{peer.name}</span>
              <span>
                Ln {peer.cursor?.line}, Col {peer.cursor?.column}
              </span>
            </span>
          ))}
        </div>
      )}

      {/* Editor Surface */}
      <div className="flex flex-1 min-h-[460px] relative overflow-hidden">
        {showLineNumbers && (
          <div
            ref={gutterRef}
            aria-hidden="true"
            className="select-none py-4 px-3 text-right font-mono text-xs leading-6 text-slate-400 dark:text-slate-600 bg-slate-50/50 dark:bg-slate-900/40 border-r border-slate-100 dark:border-slate-800/80 overflow-hidden tabular-nums min-w-[3rem]"
          >
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx + 1}>{idx + 1}</div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => handleChange(e.target.value)}
          onSelect={handleCursorMove}
          onKeyUp={handleCursorMove}
          onClick={handleCursorMove}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
              e.preventDefault();
              setShowFindReplace(true);
            }
          }}
          spellCheck={false}
          placeholder="Start typing plain text here. Changes sync character-by-character in real time..."
          aria-label="Plain text collaborative editor"
          className="flex-1 w-full h-full min-h-[460px] p-4 font-mono text-sm leading-6 bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 resize-none focus:outline-none"
        />
      </div>
    </div>
  );
}
