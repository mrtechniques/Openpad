import { Check, Copy, Globe, Link2, Lock, Share2, X } from 'lucide-react';
import { useState } from 'react';
import type { PadMetadata } from '../../shared/types.ts';

interface ShareModalProps {
  open: boolean;
  pad: PadMetadata;
  onClose: () => void;
}

export function ShareModal({ open, pad, onClose }: ShareModalProps) {
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const shareUrl = `${window.location.origin}/p/${pad.slug}`;
  const canNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback selection
      const input = document.getElementById('share-pad-url') as HTMLInputElement | null;
      input?.select();
    }
  };

  const handleNativeShare = async () => {
    try {
      await navigator.share({
        title: pad.title,
        text: `Collaborate on "${pad.title}" in OpenPad`,
        url: shareUrl,
      });
    } catch {
      // User cancelled share sheet
    }
  };

  const visibilityLabel =
    pad.visibility === 'PUBLIC'
      ? 'Public · Listed in public pads directory'
      : pad.visibility === 'PASSWORD_PROTECTED'
        ? 'Password Protected · Requires password to open'
        : 'Unlisted · Accessible only to people with this link';

  const VisibilityIcon =
    pad.visibility === 'PUBLIC'
      ? Globe
      : pad.visibility === 'PASSWORD_PROTECTED'
        ? Lock
        : Link2;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-pad-heading"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <h2
            id="share-pad-heading"
            className="text-base font-semibold text-slate-900 dark:text-white"
          >
            Share Pad
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            <VisibilityIcon className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>{visibilityLabel}</span>
          </div>

          <div className="flex items-center gap-2">
            <input
              id="share-pad-url"
              type="text"
              readOnly
              value={shareUrl}
              onClick={(e) => e.currentTarget.select()}
              className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 focus:outline-none"
            />
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
          </div>

          {canNativeShare && (
            <button
              type="button"
              onClick={handleNativeShare}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share via Device Sheet</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
