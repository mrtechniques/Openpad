import { AlertTriangle, Eye, EyeOff, Globe, Link2, Lock, Trash2, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import type {
  PadActivityItem,
  PadExpirationOption,
  PadMetadata,
  PadVisibility,
} from '../../shared/types.ts';
import { deletePad, fetchPadActivity, updatePad } from '../lib/api.ts';

interface PadSettingsModalProps {
  open: boolean;
  pad: PadMetadata;
  isOwner: boolean;
  onClose: () => void;
  onUpdated: (pad: PadMetadata) => void;
  onDeleted: () => void;
}

export function PadSettingsModal({
  open,
  pad,
  isOwner,
  onClose,
  onUpdated,
  onDeleted,
}: PadSettingsModalProps) {
  const [title, setTitle] = useState(pad.title);
  const [visibility, setVisibility] = useState<PadVisibility>(pad.visibility);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [expiration, setExpiration] = useState<PadExpirationOption | 'keep'>('keep');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activities, setActivities] = useState<PadActivityItem[]>([]);

  useEffect(() => {
    if (!open) return;
    setTitle(pad.title);
    setVisibility(pad.visibility);
    setPassword('');
    setExpiration('keep');
    setConfirmDelete(false);
    setError(null);

    if (isOwner) {
      fetchPadActivity(pad.slug)
        .then((res) => setActivities(res.activities.slice(0, 8)))
        .catch(() => setActivities([]));
    }
  }, [open, pad, isOwner]);

  if (!open) return null;

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (
      visibility === 'PASSWORD_PROTECTED' &&
      pad.visibility !== 'PASSWORD_PROTECTED' &&
      password.length < 4
    ) {
      setError('Please provide a password (minimum 4 characters) to enable protection.');
      return;
    }

    if (password && password.length < 4) {
      setError('New password must be at least 4 characters.');
      return;
    }

    setSaving(true);
    try {
      const res = await updatePad(pad.slug, {
        title: title.trim() || 'Untitled Pad',
        visibility,
        password: password || undefined,
        expiration: expiration === 'keep' ? undefined : expiration,
      });
      onUpdated(res.pad);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      await deletePad(pad.slug);
      onDeleted();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete pad.');
      setDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pad-settings-heading"
    >
      <div className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2
              id="pad-settings-heading"
              className="text-base font-semibold text-slate-900 dark:text-white"
            >
              Pad Settings
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
              /p/{pad.slug}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          {error && (
            <div
              role="alert"
              className="px-3.5 py-2.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          )}

          {/* Metadata overview */}
          <div className="grid grid-cols-2 gap-4 p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs">
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Created</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 block">
                {new Date(pad.createdAt).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Last modified</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 block">
                {new Date(pad.updatedAt).toLocaleString()}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Editor mode</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 mt-0.5 block">
                {pad.editorMode === 'PLAIN' ? 'Plain Text' : 'Rich Text'}
              </span>
            </div>
            <div>
              <span className="text-slate-500 dark:text-slate-400 block">Expiration</span>
              <span className="font-medium text-slate-900 dark:text-slate-100 tabular-nums mt-0.5 block">
                {pad.expiresAt ? new Date(pad.expiresAt).toLocaleString() : 'Never expires'}
              </span>
            </div>
          </div>

          {!isOwner ? (
            <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
              Only the original creator browser holding the HttpOnly owner capability token can
              rename this pad, change access control, or delete it.
            </div>
          ) : (
            <form onSubmit={handleSave} className="space-y-5">
              <div>
                <label
                  htmlFor="settings-title-input"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Document title
                </label>
                <input
                  id="settings-title-input"
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={120}
                  required
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div>
                <span className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-2">
                  Access mode
                </span>
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setVisibility('UNLISTED')}
                    className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                      visibility === 'UNLISTED'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Link2 className="w-4 h-4 mb-1 text-blue-600 dark:text-blue-400" />
                    <span className="text-xs font-semibold">Unlisted</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility('PUBLIC')}
                    className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                      visibility === 'PUBLIC'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Globe className="w-4 h-4 mb-1 text-blue-600 dark:text-blue-400" />
                    <span className="text-xs font-semibold">Public</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setVisibility('PASSWORD_PROTECTED')}
                    className={`flex flex-col items-start p-3 rounded-lg border text-left transition-colors ${
                      visibility === 'PASSWORD_PROTECTED'
                        ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/30 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    <Lock className="w-4 h-4 mb-1 text-blue-600 dark:text-blue-400" />
                    <span className="text-xs font-semibold">Protected</span>
                  </button>
                </div>
              </div>

              {visibility === 'PASSWORD_PROTECTED' && (
                <div>
                  <label
                    htmlFor="settings-password-input"
                    className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                  >
                    {pad.visibility === 'PASSWORD_PROTECTED'
                      ? 'Change password (leave blank to keep current)'
                      : 'Set access password'}
                  </label>
                  <div className="relative">
                    <input
                      id="settings-password-input"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      minLength={4}
                      maxLength={128}
                      placeholder={
                        pad.visibility === 'PASSWORD_PROTECTED'
                          ? 'Enter new password to rotate'
                          : 'Minimum 4 characters'
                      }
                      className="w-full px-3.5 py-2 pr-10 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
              )}

              <div>
                <label
                  htmlFor="settings-expiration-select"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  Update expiration
                </label>
                <select
                  id="settings-expiration-select"
                  value={expiration}
                  onChange={(e) => setExpiration(e.target.value as PadExpirationOption | 'keep')}
                  className="w-full px-3.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                >
                  <option value="keep">Keep current expiration</option>
                  <option value="never">Never expire</option>
                  <option value="1h">Expire in 1 hour</option>
                  <option value="24h">Expire in 24 hours</option>
                  <option value="7d">Expire in 7 days</option>
                  <option value="30d">Expire in 30 days</option>
                </select>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
                >
                  {saving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </form>
          )}

          {isOwner && activities.length > 0 && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                Recent activity
              </h3>
              <ul className="space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
                {activities.map((act) => (
                  <li key={act.id} className="flex items-center justify-between gap-3">
                    <span className="truncate">{act.action.replace(/_/g, ' ')}</span>
                    <span className="tabular-nums shrink-0">
                      {new Date(act.createdAt).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {isOwner && (
            <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
              {!confirmDelete ? (
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="text-sm font-medium text-red-600 dark:text-red-400">
                      Delete this pad
                    </div>
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Permanently erases content and all historical snapshots.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 whitespace-nowrap shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Pad</span>
                  </button>
                </div>
              ) : (
                <div className="p-4 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/30 space-y-3">
                  <div className="flex items-start gap-2.5 text-xs text-red-800 dark:text-red-200">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>
                      Are you sure? This action permanently deletes the pad and disconnects all
                      collaborators immediately.
                    </span>
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleDelete}
                      disabled={deleting}
                      className="px-3.5 py-1.5 text-xs font-medium rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-60"
                    >
                      {deleting ? 'Deleting...' : 'Confirm Delete'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
