import { ArrowRight, Check, Copy, KeyRound, Plus, ShieldAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { AnonymousSessionInfo, PadMetadata } from '../../shared/types.ts';
import { createNewPad, enterSecretCode } from '../lib/api.ts';
import { Logo } from './Logo.tsx';
import { ThemeToggle } from './ThemeToggle.tsx';

interface EntryScreenProps {
  initialError?: string | null;
  onAuthenticated: (payload: {
    pad: PadMetadata;
    session: AnonymousSessionInfo;
    justCreatedSecretCode?: string;
  }) => void;
}

export function EntryScreen({ initialError = null, onAuthenticated }: EntryScreenProps) {
  const [secretCode, setSecretCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  // Newly created pad secret code confirmation step
  const [createdResult, setCreatedResult] = useState<{
    pad: PadMetadata;
    secretCode: string;
    session: AnonymousSessionInfo;
  } | null>(null);
  const [copied, setCopied] = useState(false);

  const handleOpenPad = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmed = secretCode.trim();
    if (!trimmed) {
      setError('Please enter your secret code.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await enterSecretCode(trimmed);
      onAuthenticated({ pad: res.pad, session: res.session });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid secret code.');
      setSubmitting(false);
    }
  };

  const handleCreateNewPad = async () => {
    setError(null);
    setCreating(true);
    try {
      const res = await createNewPad({ editorMode: 'PLAIN' });
      setCreatedResult({
        pad: res.pad,
        secretCode: res.secretCode,
        session: res.session,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create a new pad.');
    } finally {
      setCreating(false);
    }
  };

  const handleCopySecret = async () => {
    if (!createdResult) return;
    try {
      await navigator.clipboard.writeText(createdResult.secretCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const el = document.getElementById('generated-secret-code') as HTMLInputElement | null;
      el?.select();
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100">
      <div className="flex justify-end p-5">
        <ThemeToggle />
      </div>

      <main className="flex-1 flex items-center justify-center px-5 pb-16">
        <div className="w-full max-w-md">
          <div className="flex flex-col items-center text-center mb-8">
            <Logo className="w-9 h-9 mb-4" />
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white">
              Welcome to OpenPad
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-2">
              Your writing space, accessible with your secret code.
            </p>
          </div>

          {createdResult ? (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  Save your secret code
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                  This key unlocks your pad. Keep it somewhere safe — for your security, it cannot
                  be recovered from the server later.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  id="generated-secret-code"
                  type="text"
                  readOnly
                  value={createdResult.secretCode}
                  onClick={(e) => e.currentTarget.select()}
                  aria-label="Generated secret code"
                  className="flex-1 min-w-0 px-3.5 py-2.5 text-sm font-mono font-semibold tracking-wider rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleCopySecret}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                >
                  {copied ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>

              <div className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200/80 dark:border-amber-900/50 text-xs text-amber-800 dark:text-amber-200">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Anyone with this owner secret code can edit, manage settings, and delete this pad.
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  onAuthenticated({
                    pad: createdResult.pad,
                    session: createdResult.session,
                    justCreatedSecretCode: createdResult.secretCode,
                  })
                }
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                <span>Open Editor</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
              {error && (
                <div
                  role="alert"
                  className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
                >
                  {error}
                </div>
              )}

              <form onSubmit={handleOpenPad} className="space-y-4">
                <div>
                  <label
                    htmlFor="secret-code-input"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                  >
                    Secret code
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="secret-code-input"
                      type="text"
                      value={secretCode}
                      onChange={(e) => setSecretCode(e.target.value)}
                      placeholder="OP-XXXXX-XXXXX-XXXXX"
                      autoComplete="off"
                      spellCheck={false}
                      autoFocus
                      className="w-full pl-10 pr-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/25 focus:border-blue-600"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={submitting || creating}
                  className="w-full py-2.5 px-4 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white transition-colors"
                >
                  {submitting ? 'Verifying...' : 'Open Pad'}
                </button>
              </form>

              <div className="relative flex items-center py-1">
                <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
                <span className="mx-3 text-xs text-slate-400 dark:text-slate-500">or</span>
                <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
              </div>

              <button
                type="button"
                onClick={handleCreateNewPad}
                disabled={creating || submitting}
                className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800/80 disabled:opacity-60 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>{creating ? 'Generating secret code...' : 'Create New Pad'}</span>
              </button>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
