import {
  ArrowRight,
  Download,
  FileCode2,
  FileText,
  GitBranch,
  History,
  Lock,
  ShieldCheck,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PublicPadSummary } from '../../shared/types.ts';
import { fetchPublicPads } from '../lib/api.ts';
import { CreatePadModal } from './CreatePadModal.tsx';
import { Logo } from './Logo.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';

interface LandingPageProps {
  onNavigatePad: (slug: string) => void;
}

export function LandingPage({ onNavigatePad }: LandingPageProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [modalDefaultVisibility, setModalDefaultVisibility] = useState<'UNLISTED' | 'PUBLIC'>('UNLISTED');
  const [previewTab, setPreviewTab] = useState<'rich' | 'plain'>('rich');
  const [publicPads, setPublicPads] = useState<PublicPadSummary[]>([]);
  const [loadingPublic, setLoadingPublic] = useState(true);

  useEffect(() => {
    let active = true;
    fetchPublicPads()
      .then((res) => {
        if (active) setPublicPads(res.pads);
      })
      .catch(() => {
        if (active) setPublicPads([]);
      })
      .finally(() => {
        if (active) setLoadingPublic(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const openCreator = (visibility: 'UNLISTED' | 'PUBLIC' = 'UNLISTED') => {
    setModalDefaultVisibility(visibility);
    setModalOpen(true);
  };

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      {/* Top Navigation Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-[#0B0F17]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="flex items-center gap-2.5 text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            <Logo className="w-6 h-6" />
            <span>OpenPad</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a
              href="#features"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Features
            </a>
            <a
              href="#how-it-works"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              How It Works
            </a>
            <a
              href="#public-pads"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Public Pads
            </a>
            <a
              href="#privacy"
              className="hover:text-slate-900 dark:hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              Privacy
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <ThemeToggle />
            <button
              type="button"
              onClick={() => openCreator('UNLISTED')}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap shrink-0"
            >
              Create Pad
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1">
        {/* Hero Section */}
        <section className="max-w-6xl mx-auto px-5 sm:px-8 pt-14 pb-20 sm:pt-20 sm:pb-24">
          <div className="grid lg:grid-cols-12 gap-12 lg:gap-10 items-center">
            <div className="lg:col-span-6 space-y-6">
              <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Anonymous-first · Real-time Yjs CRDT · Plain &amp; Rich Text
              </p>

              <h1 className="text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white leading-[1.1] [text-wrap:balance]">
                Write Together. Anywhere.
              </h1>

              <p className="text-base sm:text-lg text-slate-600 dark:text-slate-300 leading-relaxed max-w-xl">
                A simple space for ideas, notes, and collaboration. Create a pad, share the link,
                and start writing together.
              </p>

              <div className="flex flex-wrap items-center gap-3.5 pt-2">
                <button
                  type="button"
                  onClick={() => openCreator('UNLISTED')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors whitespace-nowrap shrink-0"
                >
                  <span>Create a New Pad</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
                <a
                  href="#how-it-works"
                  className="inline-flex items-center px-5 py-2.5 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors whitespace-nowrap shrink-0"
                >
                  Learn More
                </a>
              </div>

              <p className="text-xs text-slate-500 dark:text-slate-400 pt-1">
                No signup required · Instant shareable URLs · Automatic version history
              </p>
            </div>

            {/* Subtle Collaborative Editor Preview */}
            <div className="lg:col-span-6">
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60 overflow-hidden shadow-sm">
                <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Logo className="w-4 h-4 shrink-0" />
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      Architecture Notes
                    </span>
                    <span className="text-xs text-slate-400 dark:text-slate-500 whitespace-nowrap">
                      · Unlisted
                    </span>
                  </div>

                  <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPreviewTab('rich')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                        previewTab === 'rich'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Rich Text
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewTab('plain')}
                      className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors ${
                        previewTab === 'plain'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      Plain Text
                    </button>
                  </div>
                </div>

                <div className="p-5 sm:p-6 bg-white dark:bg-[#0E1420] min-h-[260px]">
                  {previewTab === 'rich' ? (
                    <div className="space-y-3 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
                      <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                        Release Checklist
                      </h3>
                      <p>
                        Concurrent edits merge conflict-free via Yjs CRDT state vectors{' '}
                        <span className="inline-block border-r-2 border-blue-600 pr-0.5">
                          across all active sessions
                        </span>
                        <span className="ml-1 inline-block px-1.5 py-0.5 text-[10px] font-semibold bg-blue-600 text-white rounded">
                          Cobalt Fox
                        </span>
                      </p>
                      <ul className="list-disc pl-5 space-y-1.5 text-slate-600 dark:text-slate-300">
                        <li>Debounced incremental persistence and immutable snapshots</li>
                        <li>Argon2id password protection for restricted links</li>
                        <li>One-click export to TXT, Markdown, and PDF</li>
                      </ul>
                    </div>
                  ) : (
                    <pre className="font-mono text-xs sm:text-[13px] leading-6 text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
{`1  # Release Checklist
2  
3  - Real-time Y.Text delta sync over WebSocket
4  - Automatic snapshot checkpoints every session
5  - Capability cookie ownership without accounts`}
                    </pre>
                  )}
                </div>

                <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>openpad.app/p/x8K2mQ9pL4vR</span>
                  <span className="tabular-nums">42 words · 286 chars</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Core Capabilities Bento Grid */}
        <section
          id="features"
          className="border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0D121C] py-20"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-2xl mb-12">
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                Built for calm, conflict-free collaboration
              </h2>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 mt-2.5 leading-relaxed">
                Every pad runs on a real CRDT document engine with persistent incremental updates,
                version snapshots, and strict capability-based access control.
              </p>
            </div>

            <div className="grid md:grid-cols-6 gap-5">
              <div className="md:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7">
                <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
                  <GitBranch className="w-4 h-4" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Conflict-Free Real-Time Sync
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed max-w-xl">
                  Powered by Yjs CRDT over WebSockets. Multiple collaborators can type in the same
                  sentence simultaneously without overwriting each other, even across network drops
                  and automatic reconnections.
                </p>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7">
                <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
                  <Users className="w-4 h-4" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Live Presence &amp; Cursors
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                  See active participants with distinct colors and live cursor positions without
                  requiring anyone to sign in.
                </p>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7">
                <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
                  <FileCode2 className="w-4 h-4" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Plain &amp; Rich Modes
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                  Choose a fast monospace editor with line numbers and find/replace, or structured
                  rich formatting with Tiptap.
                </p>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7">
                <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
                  <History className="w-4 h-4" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Immutable Version History
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                  Automatic debounced saves and point-in-time snapshots let creators preview and
                  restore earlier versions safely.
                </p>
              </div>

              <div className="md:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-7">
                <div className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-800 flex items-center justify-center text-blue-600 dark:text-blue-400 mb-4">
                  <Download className="w-4 h-4" />
                </div>
                <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                  Portable Exports
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-2 leading-relaxed">
                  Download any pad cleanly as Plain Text (.txt), Markdown (.md), or formatted PDF
                  at any moment.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Three-Step Explanation */}
        <section id="how-it-works" className="py-20 border-t border-slate-200/80 dark:border-slate-800/80">
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="max-w-xl mb-12">
              <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
                From blank page to shared workspace in seconds
              </h2>
            </div>

            <div className="grid md:grid-cols-3 gap-8">
              <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-slate-800">
                <span className="font-mono text-xs font-medium text-blue-600 dark:text-blue-400 tabular-nums">
                  01
                </span>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Create a pad
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Pick Plain Text or Rich Text, choose Public, Unlisted, or Password Protected access,
                  and get an unpredictable high-entropy URL immediately.
                </p>
              </div>

              <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-slate-800">
                <span className="font-mono text-xs font-medium text-blue-600 dark:text-blue-400 tabular-nums">
                  02
                </span>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Share the link
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Send the link to teammates or open it on another device. Collaborators join
                  without creating accounts while your browser keeps an HttpOnly owner token.
                </p>
              </div>

              <div className="space-y-2.5 pt-4 border-t border-slate-200 dark:border-slate-800">
                <span className="font-mono text-xs font-medium text-blue-600 dark:text-blue-400 tabular-nums">
                  03
                </span>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Write and recover
                </h3>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Every edit is incrementally synchronized and persisted. Review historical
                  snapshots, restore past versions, or export your finished document.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* Public Pads Directory */}
        <section
          id="public-pads"
          className="py-20 border-t border-slate-200/80 dark:border-slate-800/80 bg-slate-50/50 dark:bg-[#0D121C]"
        >
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
              <div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                  Public Pads
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 mt-1.5">
                  Open documents explicitly shared as Public by their creators.
                </p>
              </div>
              <button
                type="button"
                onClick={() => openCreator('PUBLIC')}
                className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                New Public Pad
              </button>
            </div>

            {loadingPublic ? (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-32 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse"
                  />
                ))}
              </div>
            ) : publicPads.length === 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  No public pads have been published yet. Unlisted and password-protected pads
                  never appear here.
                </p>
                <button
                  type="button"
                  onClick={() => openCreator('PUBLIC')}
                  className="mt-4 inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                >
                  Create First Public Pad
                </button>
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {publicPads.map((item) => (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => onNavigatePad(item.slug)}
                    className="text-left rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 hover:border-blue-500/60 dark:hover:border-blue-500/60 transition-colors flex flex-col justify-between gap-3"
                  >
                    <div>
                      <h3 className="text-base font-semibold text-slate-900 dark:text-white truncate">
                        {item.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                        {item.editorMode === 'PLAIN' ? 'Plain Text' : 'Rich Text'} · Updated{' '}
                        {new Date(item.updatedAt).toLocaleDateString()}
                      </p>
                      <p className="text-sm text-slate-600 dark:text-slate-300 mt-3 line-clamp-2">
                        {item.excerpt || 'Empty document ready for writing.'}
                      </p>
                    </div>
                    <span className="text-xs font-medium text-blue-600 dark:text-blue-400">
                      Open pad →
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Privacy & Security Section */}
        <section id="privacy" className="py-20 border-t border-slate-200/80 dark:border-slate-800/80">
          <div className="max-w-6xl mx-auto px-5 sm:px-8">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 sm:p-10 grid md:grid-cols-12 gap-8 items-center">
              <div className="md:col-span-7 space-y-3">
                <div className="inline-flex items-center gap-2 text-xs font-medium text-blue-600 dark:text-blue-400">
                  <ShieldCheck className="w-4 h-4" />
                  <span>Privacy &amp; Ownership Architecture</span>
                </div>
                <h2 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                  Anonymous to write. Cryptographically protected to manage.
                </h2>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  Unlisted pad URLs are generated with 72 bits of random entropy. Password-protected
                  pads verify credentials with Argon2id on the server, and administrative actions
                  like deleting a pad or restoring history require the creator&apos;s HttpOnly
                  capability token.
                </p>
              </div>
              <div className="md:col-span-5 grid grid-cols-1 gap-3 text-sm text-slate-700 dark:text-slate-300">
                <div className="flex items-start gap-3 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                  <Lock className="w-4 h-4 mt-0.5 text-slate-500 shrink-0" />
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">
                      Argon2id Passwords
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Passwords are never stored in plaintext or sent to clients.
                    </div>
                  </div>
                </div>
                <div className="flex items-start gap-3 p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                  <FileText className="w-4 h-4 mt-0.5 text-slate-500 shrink-0" />
                  <div>
                    <div className="font-medium text-slate-900 dark:text-white">
                      Server-Side Sanitization
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      Rich text snapshots and URLs are sanitized against script injection.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-200 dark:border-slate-800 py-8">
        <div className="max-w-6xl mx-auto px-5 sm:px-8 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <div className="flex items-center gap-2">
            <Logo className="w-4 h-4" />
            <span className="font-medium text-slate-700 dark:text-slate-300">OpenPad</span>
            <span>·</span>
            <span>Real-time collaborative writing</span>
          </div>
          <div className="flex items-center gap-5">
            <a href="#features" className="hover:text-slate-900 dark:hover:text-white">
              Features
            </a>
            <a href="#how-it-works" className="hover:text-slate-900 dark:hover:text-white">
              How It Works
            </a>
            <button
              type="button"
              onClick={() => openCreator('UNLISTED')}
              className="hover:text-slate-900 dark:hover:text-white"
            >
              Create Pad
            </button>
          </div>
        </div>
      </footer>

      <CreatePadModal
        open={modalOpen}
        defaultVisibility={modalDefaultVisibility}
        onClose={() => setModalOpen(false)}
        onCreated={(slug) => {
          setModalOpen(false);
          onNavigatePad(slug);
        }}
      />
    </div>
  );
}
