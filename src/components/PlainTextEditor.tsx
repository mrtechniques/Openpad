import { useEffect, useMemo, useRef, useState } from 'react';
import * as Y from 'yjs';
import type { EditorPreferences } from '../../shared/types.ts';
import type { SocketIOYjsProvider } from '../lib/yjs-provider.ts';

interface PlainTextEditorProps {
  provider: SocketIOYjsProvider;
  canEdit: boolean;
  preferences: EditorPreferences;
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
}: PlainTextEditorProps) {
  const [text, setText] = useState<string>(() => provider.doc.getText('plain').toString());
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);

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

  const handleChange = (nextValue: string) => {
    if (!canEdit) return;
    const yText = provider.doc.getText('plain');
    provider.doc.transact(() => {
      applyMinimalDiff(yText, nextValue);
    }, 'local-plain');
  };

  const stats = useMemo(() => {
    const trimmed = text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = text.length;
    return { words, chars };
  }, [text]);

  const lineCount = Math.max(1, text.split('\n').length);
  const paddingClass = preferences.uiDensity === 'compact' ? 'py-4 px-4 sm:px-6' : 'py-7 px-5 sm:px-10';

  return (
    <div className={`flex flex-col flex-1 min-h-0 ${BG_MAP[preferences.editorBackground]}`}>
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

      {(preferences.showWordCount || preferences.showCharCount || !canEdit) && (
        <div className="px-5 py-2 border-t border-slate-100 dark:border-slate-800/70 flex items-center justify-between text-xs text-slate-400 dark:text-slate-500 tabular-nums">
          <span>{!canEdit ? 'Read-only access' : ''}</span>
          <div className="flex items-center gap-3">
            {preferences.showWordCount && <span>{stats.words} words</span>}
            {preferences.showWordCount && preferences.showCharCount && (
              <span aria-hidden="true">·</span>
            )}
            {preferences.showCharCount && <span>{stats.chars} chars</span>}
          </div>
        </div>
      )}
    </div>
  );
}
