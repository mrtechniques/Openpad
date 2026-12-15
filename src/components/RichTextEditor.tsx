import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCursor from '@tiptap/extension-collaboration-cursor';
import Link from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Code2,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Quote,
  Redo2,
  Underline as UnderlineIcon,
  Undo2,
  Unlink,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { SocketIOYjsProvider } from '../lib/yjs-provider.ts';

interface RichTextEditorProps {
  provider: SocketIOYjsProvider;
  onContentChange?: (payload: { text: string; html: string }) => void;
}

export function RichTextEditor({ provider, onContentChange }: RichTextEditorProps) {
  const [plainSnapshot, setPlainSnapshot] = useState('');
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const editor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          history: false, // Yjs Collaboration manages collaborative undo/redo history
        }),
        Underline,
        Link.configure({
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: 'noopener noreferrer nofollow',
            target: '_blank',
          },
          validate: (href) => /^(https?:|mailto:)/i.test(href),
        }),
        Placeholder.configure({
          placeholder: 'Start writing together...',
        }),
        Collaboration.configure({
          document: provider.doc,
          field: 'prosemirror',
        }),
        CollaborationCursor.configure({
          provider,
          user: {
            name: provider.identity.name,
            color: provider.identity.color,
          },
        }),
      ],
      editorProps: {
        attributes: {
          class: 'openpad-prosemirror p-5 sm:p-7 text-slate-900 dark:text-slate-100',
          'aria-label': 'Rich text collaborative editor',
        },
      },
      onCreate: ({ editor: ed }) => {
        const text = ed.getText();
        const html = ed.getHTML();
        setPlainSnapshot(text);
        onContentChange?.({ text, html });
      },
      onUpdate: ({ editor: ed }) => {
        const text = ed.getText();
        const html = ed.getHTML();
        setPlainSnapshot(text);
        onContentChange?.({ text, html });
      },
    },
    [provider],
  );

  // Sync user identity updates if needed
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      editor.commands.updateUser({
        name: provider.identity.name,
        color: provider.identity.color,
      });
    }
  }, [editor, provider.identity.name, provider.identity.color]);

  const stats = useMemo(() => {
    const trimmed = plainSnapshot.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = plainSnapshot.length;
    return { words, chars };
  }, [plainSnapshot]);

  const applyLink = (e: FormEvent) => {
    e.preventDefault();
    setLinkError(null);
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      editor?.chain().focus().unsetLink().run();
      setShowLinkInput(false);
      return;
    }

    const normalized = /^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;

    try {
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
        setLinkError('Only http, https, or mailto links are allowed.');
        return;
      }
      editor?.chain().focus().extendMarkRange('link').setLink({ href: parsed.toString() }).run();
      setShowLinkInput(false);
      setLinkUrl('');
    } catch {
      setLinkError('Please enter a valid URL.');
    }
  };

  if (!editor) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] p-8 min-h-[460px] animate-pulse" />
    );
  }

  const ToolbarButton = ({
    active,
    disabled,
    onClick,
    title,
    children,
  }: {
    active?: boolean;
    disabled?: boolean;
    onClick: () => void;
    title: string;
    children: React.ReactNode;
  }) => (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={`inline-flex items-center justify-center w-8 h-8 rounded-md text-xs font-medium transition-colors shrink-0 ${
        active
          ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
          : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-white'
      } disabled:opacity-35`}
    >
      {children}
    </button>
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0E1420] overflow-hidden">
      {/* Responsive Rich Text Formatting Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/80">
        <div className="flex items-center gap-0.5 flex-wrap">
          <ToolbarButton
            title="Undo"
            disabled={!editor.can().undo()}
            onClick={() => editor.chain().focus().undo().run()}
          >
            <Undo2 className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Redo"
            disabled={!editor.can().redo()}
            onClick={() => editor.chain().focus().redo().run()}
          >
            <Redo2 className="w-4 h-4" />
          </ToolbarButton>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1.5" aria-hidden="true" />

          <ToolbarButton
            title="Bold"
            active={editor.isActive('bold')}
            onClick={() => editor.chain().focus().toggleBold().run()}
          >
            <Bold className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Italic"
            active={editor.isActive('italic')}
            onClick={() => editor.chain().focus().toggleItalic().run()}
          >
            <Italic className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Underline"
            active={editor.isActive('underline')}
            onClick={() => editor.chain().focus().toggleUnderline().run()}
          >
            <UnderlineIcon className="w-4 h-4" />
          </ToolbarButton>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1.5" aria-hidden="true" />

          <ToolbarButton
            title="Heading 1"
            active={editor.isActive('heading', { level: 1 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
          >
            <Heading1 className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Heading 2"
            active={editor.isActive('heading', { level: 2 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Heading 3"
            active={editor.isActive('heading', { level: 3 })}
            onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 className="w-4 h-4" />
          </ToolbarButton>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1.5" aria-hidden="true" />

          <ToolbarButton
            title="Bullet List"
            active={editor.isActive('bulletList')}
            onClick={() => editor.chain().focus().toggleBulletList().run()}
          >
            <List className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Numbered List"
            active={editor.isActive('orderedList')}
            onClick={() => editor.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Blockquote"
            active={editor.isActive('blockquote')}
            onClick={() => editor.chain().focus().toggleBlockquote().run()}
          >
            <Quote className="w-4 h-4" />
          </ToolbarButton>
          <ToolbarButton
            title="Code Block"
            active={editor.isActive('codeBlock')}
            onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          >
            <Code2 className="w-4 h-4" />
          </ToolbarButton>

          <span className="h-4 w-px bg-slate-200 dark:bg-slate-700 mx-1.5" aria-hidden="true" />

          <ToolbarButton
            title="Insert or edit link"
            active={editor.isActive('link') || showLinkInput}
            onClick={() => {
              const currentHref = editor.getAttributes('link').href as string | undefined;
              setLinkUrl(currentHref || '');
              setLinkError(null);
              setShowLinkInput((v) => !v);
            }}
          >
            <Link2 className="w-4 h-4" />
          </ToolbarButton>
          {editor.isActive('link') && (
            <ToolbarButton
              title="Remove link"
              onClick={() => editor.chain().focus().unsetLink().run()}
            >
              <Unlink className="w-4 h-4" />
            </ToolbarButton>
          )}
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          <span>{stats.words} words</span>
          <span aria-hidden="true">·</span>
          <span>{stats.chars} chars</span>
        </div>
      </div>

      {/* Inline Link Input Bar */}
      {showLinkInput && (
        <form
          onSubmit={applyLink}
          className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex flex-wrap items-center gap-2"
        >
          <input
            type="text"
            value={linkUrl}
            onChange={(e) => setLinkUrl(e.target.value)}
            placeholder="https://example.com"
            className="flex-1 min-w-[200px] px-3 py-1.5 text-xs rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 hover:bg-blue-700 text-white"
          >
            Apply Link
          </button>
          <button
            type="button"
            onClick={() => setShowLinkInput(false)}
            className="px-2.5 py-1.5 text-xs text-slate-600 dark:text-slate-300 hover:text-slate-900"
          >
            Cancel
          </button>
          {linkError && <span className="text-xs text-red-600 dark:text-red-400">{linkError}</span>}
        </form>
      )}

      {/* Editor Canvas */}
      <div className="flex-1 overflow-y-auto">
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
