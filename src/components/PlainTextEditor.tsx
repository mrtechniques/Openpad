import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { EditorPreferences } from '../../shared/types.ts';
import type { SocketIOYjsProvider } from '../lib/yjs-provider.ts';

interface PlainTextEditorProps {
  provider: SocketIOYjsProvider;
  canEdit: boolean;
  preferences: EditorPreferences;
  onContentChange?: (text: string) => void;
  onSaveShortcut?: () => void;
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

const FONT_FAMILY_MAP: Record<EditorPreferences['fontFamily'], string> = {
  sans: 'font-sans',
  mono: 'font-mono',
  serif: 'font-serif',
};

const FONT_SIZE_MAP: Record<EditorPreferences['fontSize'], string> = {
  sm: 'text-sm',
  md: 'text-base',
  lg: 'text-lg',
  xl: 'text-xl',
};

const LINE_SPACING_MAP: Record<EditorPreferences['lineSpacing'], string> = {
  compact: 'leading-6',
  comfortable: 'leading-7',
  relaxed: 'leading-8',
};

const WIDTH_MAP: Record<EditorPreferences['textWidth'], string> = {
  narrow: 'max-w-2xl',
  medium: 'max-w-4xl',
  full: 'max-w-none',
};

const BG_MAP: Record<EditorPreferences['editorBackground'], string> = {
  paper: 'bg-white dark:bg-[#0B0F17]',
  neutral: 'bg-slate-50/70 dark:bg-[#0E131D]',
  slate: 'bg-stone-50/80 dark:bg-[#111622]',
};

export function PlainTextEditor({
  provider,
  canEdit,
  preferences,
  onContentChange,
  onSaveShortcut,
}: PlainTextEditorProps) {
  const [text, setText] = useState<string>(() => provider.doc.getText('plain').toString());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);

  // Find & Replace state (toggled by Ctrl/Cmd+F or Find button)
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceQuery, setReplaceQuery] = useState('');
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  useEffect(() => {
    const yText = provider.doc.getText('plain');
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
    };
  }, [provider, onContentChange]);

  const handleChange = useCallback(
    (nextValue: string) => {
      if (!canEdit) return;
      const yText = provider.doc.getText('plain');
      provider.doc.transact(() => {
        applyMinimalDiff(yText, nextValue);
      }, 'local-plain');
    },
    [provider, canEdit],
  );

  // Keyboard shortcuts: Ctrl/Cmd+F (Find), Ctrl/Cmd+S (Save), Esc (close Find)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFindOpen(true);
        requestAnimationFrame(() => findInputRef.current?.focus());
      } else if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        onSaveShortcut?.();
      } else if (e.key === 'Escape' && findOpen) {
        setFindOpen(false);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [findOpen, onSaveShortcut]);

  const matchIndices = useMemo(() => {
    if (!findQuery) return [];
    const indices: number[] = [];
    const needle = findQuery.toLowerCase();
    const haystack = text.toLowerCase();
    let idx = haystack.indexOf(needle, 0);
    while (idx !== -1 && indices.length < 2000) {
      indices.push(idx);
      idx = haystack.indexOf(needle, idx + Math.max(1, needle.length));
    }
    return indices;
  }, [text, findQuery]);

  useEffect(() => {
    if (matchIndices.length === 0) {
      setActiveMatchIdx(0);
    } else if (activeMatchIdx >= matchIndices.length) {
      setActiveMatchIdx(0);
    }
  }, [matchIndices.length, activeMatchIdx]);

  const jumpToMatch = (idx: number) => {
    if (matchIndices.length === 0 || !textareaRef.current) return;
    const wrapped = (idx + matchIndices.length) % matchIndices.length;
    setActiveMatchIdx(wrapped);
    const start = matchIndices[wrapped];
    const end = start + findQuery.length;
    textareaRef.current.focus();
    textareaRef.current.setSelectionRange(start, end);
  };

  const handleReplaceCurrent = () => {
    if (!canEdit || matchIndices.length === 0 || !findQuery) return;
    const start = matchIndices[activeMatchIdx] ?? matchIndices[0];
    const nextValue =
      text.slice(0, start) + replaceQuery + text.slice(start + findQuery.length);
    handleChange(nextValue);
  };

  const handleReplaceAll = () => {
    if (!canEdit || matchIndices.length === 0 || !findQuery) return;
    const escaped = findQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(escaped, 'gi');
    const nextValue = text.replace(regex, replaceQuery);
    handleChange(nextValue);
  };

  const stats = useMemo(() => {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    return { words, chars };
  }, [text]);

  const lineCount = Math.max(1, text.split('\n').length);
  const paddingClass =
    preferences.uiDensity === 'compact' ? 'py-4 px-4 sm:px-6' : 'py-7 px-5 sm:px-10';

  return (
    <div className={`flex flex-col flex-1 min-h-0 ${BG_MAP[preferences.editorBackground]}`}>
      {findOpen && (
        <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-900/90 px-4 py-2">
          <div className={`mx-auto ${WIDTH_MAP[preferences.textWidth]} flex flex-wrap items-center gap-2`}>
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 pointer-events-none" />
              <input
                ref={findInputRef}
                type="text"
                value={findQuery}
                onChange={(e) => {
                  setFindQuery(e.target.value);
                  setActiveMatchIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
                  }
                }}
                placeholder="Find..."
                className="pl-8 pr-3 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600 w-44 sm:w-52"
              />
            </div>

            <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums min-w-[3.2rem]">
              {matchIndices.length > 0 ? `${activeMatchIdx + 1}/${matchIndices.length}` : '0/0'}
            </span>

            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => jumpToMatch(activeMatchIdx - 1)}
                disabled={matchIndices.length === 0}
                title="Previous match"
                aria-label="Previous match"
                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => jumpToMatch(activeMatchIdx + 1)}
                disabled={matchIndices.length === 0}
                title="Next match"
                aria-label="Next match"
                className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35"
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </div>

            {canEdit && (
              <>
                <input
                  type="text"
                  value={replaceQuery}
                  onChange={(e) => setReplaceQuery(e.target.value)}
                  placeholder="Replace with..."
                  className="px-2.5 py-1 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 focus:outline-none focus:border-blue-600 w-36 sm:w-44"
                />
                <button
                  type="button"
                  onClick={handleReplaceCurrent}
                  disabled={matchIndices.length === 0}
                  className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  Replace
                </button>
                <button
                  type="button"
                  onClick={handleReplaceAll}
                  disabled={matchIndices.length === 0}
                  className="px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-40"
                >
                  All
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setFindOpen(false);
                textareaRef.current?.focus();
              }}
              aria-label="Close find and replace"
              className="ml-auto p-1 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <div className={`flex-1 flex min-h-0 w-full mx-auto ${WIDTH_MAP[preferences.textWidth]}`}>
        {preferences.showLineNumbers && (
          <div
            ref={gutterRef}
            aria-hidden="true"
            className={`select-none ${paddingClass} !pr-3 text-right font-mono text-xs ${LINE_SPACING_MAP[preferences.lineSpacing]} text-slate-400 dark:text-slate-600 overflow-hidden tabular-nums min-w-[3rem]`}
          >
            {Array.from({ length: lineCount }, (_, idx) => (
              <div key={idx + 1}>{idx + 1}</div>
            ))}
          </div>
        )}

        <textarea
          ref={textareaRef}
          value={text}
          readOnly={!canEdit}
          onChange={(e) => handleChange(e.target.value)}
          onScroll={(e) => {
            if (gutterRef.current) {
              gutterRef.current.scrollTop = e.currentTarget.scrollTop;
            }
          }}
          spellCheck={preferences.spellCheck}
          placeholder={canEdit ? 'Start writing...' : 'Read-only view'}
          aria-label="Plain text collaborative editor"
          className={`flex-1 w-full h-full min-h-[calc(100vh-8rem)] ${paddingClass} ${FONT_FAMILY_MAP[preferences.fontFamily]} ${FONT_SIZE_MAP[preferences.fontSize]} ${LINE_SPACING_MAP[preferences.lineSpacing]} bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-600 resize-none focus:outline-none`}
        />
      </div>

      <div className="px-5 py-2 border-t border-slate-100 dark:border-slate-800/70 flex items-center justify-between text-xs text-slate-400 dark:text-slate-500 tabular-nums">
        <div className="flex items-center gap-3">
          {!canEdit && <span>Read-only access</span>}
          <button
            type="button"
            onClick={() => {
              setFindOpen((v) => !v);
              requestAnimationFrame(() => findInputRef.current?.focus());
            }}
            className="inline-flex items-center gap-1 hover:text-slate-700 dark:hover:text-slate-300"
            title="Find & Replace (Ctrl/Cmd+F)"
          >
            <Search className="w-3 h-3" />
            <span>Find</span>
          </button>
        </div>

        {(preferences.showWordCount || preferences.showCharCount) && (
          <div className="flex items-center gap-3">
            {preferences.showWordCount && <span>{stats.words} words</span>}
            {preferences.showWordCount && preferences.showCharCount && (
              <span aria-hidden="true">·</span>
            )}
            {preferences.showCharCount && <span>{stats.chars} chars</span>}
          </div>
        )}
      </div>
    </div>
  );
}
