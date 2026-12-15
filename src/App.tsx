import { AlertCircle } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { parseCanonicalPath } from '../shared/path.ts';
import { Logo } from './components/Logo.tsx';
import { PadWorkspace } from './components/PadWorkspace.tsx';
import { ThemeToggle } from './components/ThemeToggle.tsx';

function readUrlState(): {
  pathname: string;
  inviteToken?: string;
} {
  const params = new URLSearchParams(window.location.search);
  const invite = params.get('invite')?.trim() || undefined;
  return {
    pathname: window.location.pathname,
    inviteToken: invite,
  };
}

export default function App() {
  const [urlState, setUrlState] = useState(readUrlState);

  useEffect(() => {
    const onPopState = () => {
      setUrlState(readUrlState());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = useCallback((nextPath: string) => {
    const normalized = nextPath.startsWith('/') ? nextPath : `/${nextPath}`;
    if (window.location.pathname !== normalized || window.location.search) {
      window.history.pushState({}, '', normalized);
    }
    setUrlState({ pathname: normalized, inviteToken: undefined });
  }, []);

  const parsed = parseCanonicalPath(urlState.pathname);

  if (!parsed.ok) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] text-slate-900 dark:text-slate-100 flex flex-col">
        <header className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-slate-800/80">
          <button
            type="button"
            onClick={() => navigateTo('/')}
            className="flex items-center gap-2 text-sm font-bold tracking-tight"
          >
            <Logo className="w-5 h-5" />
            <span>OpenPad</span>
          </button>
          <ThemeToggle />
        </header>
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-sm w-full rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-7 text-center space-y-4">
            <AlertCircle className="w-7 h-7 text-slate-400 mx-auto" />
            <h1 className="text-base font-semibold">Invalid document path</h1>
            <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
              {parsed.error}
            </p>
            <button
              type="button"
              onClick={() => navigateTo('/')}
              className="w-full py-2.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              Open Root Document (/)
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <PadWorkspace
      key={parsed.canonicalPath}
      canonicalPath={parsed.canonicalPath}
      displayPath={parsed.displayPath}
      inviteToken={urlState.inviteToken}
      onNavigate={navigateTo}
    />
  );
}
