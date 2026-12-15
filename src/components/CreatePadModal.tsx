import { Eye, EyeOff, FileCode2, FileText, Globe, Link2, Lock, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { EditorMode, PadExpirationOption, PadVisibility } from '../../shared/types.ts';
import { createPad } from '../lib/api.ts';

interface CreatePadModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (slug: string) => void;
  defaultVisibility?: PadVisibility;
}

export function CreatePadModal({
  open,
  onClose,
  onCreated,
  defaultVisibility = 'UNLISTED',
}: CreatePadModalProps) {
  const [title, setTitle] = useState('');
  const [editorMode, setEditorMode] = useState<EditorMode>('RICH');
  const [visibility, setVisibility] = useState<PadVisibility>(defaultVisibility);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiration, setExpiration] = useState<PadExpirationOption>('never');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (visibility === 'PASSWORD_PROTECTED' && password.length < 4) {
      setError('Please enter a password of at least 4 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await createPad({
        title: title.trim() || undefined,
        editorMode,
        visibility,
        password: visibility === 'PASSWORD_PROTECTED' ? password : undefined,
        expiration,
      });
      onCreated(res.pad.slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create pad.');
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-pad-title"
    >
      <div className="w-full max-w-lg rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-lg overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2
              id="create-pad-title"
              className="text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              Create a New Pad
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Instant anonymous workspace · No account required
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-sm text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          <div>
            <label
              htmlFor="pad-title-input"
              className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
            >
              Document title <span className="text-slate-400 font-normal">(optional)</span>
            </label>
            <input
              id="pad-title-input"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={120}
              placeholder="e.g. Q4 Product Architecture Notes"
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            />
          </div>

          <div>
            <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-2">
              Editor mode
            </span>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => setEditorMode('RICH')}
                className={`flex items-start gap-3 p-3.5 rounded-lg border text-left transition-colors ${
                  editorMode === 'RICH'
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <FileText className="w-4 h-4 mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <div>
                  <div className="text-sm font-medium">Rich Text</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Headings, lists, links & code
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setEditorMode('PLAIN')}
                className={`flex items-start gap-3 p-3.5 rounded-lg border text-left transition-colors ${
                  editorMode === 'PLAIN'
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <FileCode2 className="w-4 h-4 mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" />
                <div>
                  <div className="text-sm font-medium">Plain Text</div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Monospace, lines & find/replace
                  </div>
                </div>
              </button>
            </div>
          </div>

          <div>
            <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-2">
              Access control
            </span>
            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={() => setVisibility('UNLISTED')}
                className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                  visibility === 'UNLISTED'
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Link2 className="w-4 h-4 mb-1.5 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-semibold">Unlisted</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Anyone with link
                </span>
              </button>

              <button
                type="button"
                onClick={() => setVisibility('PUBLIC')}
                className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                  visibility === 'PUBLIC'
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Globe className="w-4 h-4 mb-1.5 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-semibold">Public</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Listed directory
                </span>
              </button>

              <button
                type="button"
                onClick={() => setVisibility('PASSWORD_PROTECTED')}
                className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                  visibility === 'PASSWORD_PROTECTED'
                    ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                    : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/60 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Lock className="w-4 h-4 mb-1.5 text-blue-600 dark:text-blue-400" />
                <span className="text-xs font-semibold">Protected</span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                  Password gate
                </span>
              </button>
            </div>
          </div>

          {visibility === 'PASSWORD_PROTECTED' && (
            <div>
              <label
                htmlFor="pad-password-input"
                className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
              >
                Access password
              </label>
              <div className="relative">
                <input
                  id="pad-password-input"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  minLength={4}
                  maxLength={128}
                  required
                  placeholder="Minimum 4 characters"
                  className="w-full px-3.5 py-2.5 pr-10 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="pad-expiration-select"
              className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
            >
              Auto-expiration
            </label>
            <select
              id="pad-expiration-select"
              value={expiration}
              onChange={(e) => setExpiration(e.target.value as PadExpirationOption)}
              className="w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600/30 focus:border-blue-600"
            >
              <option value="never">Never expire</option>
              <option value="1h">1 hour</option>
              <option value="24h">24 hours</option>
              <option value="7d">7 days</option>
              <option value="30d">30 days</option>
            </select>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-5 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white transition-colors whitespace-nowrap shrink-0"
            >
              {submitting ? 'Creating...' : 'Create Pad'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
