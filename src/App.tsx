import { Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { AnonymousSessionInfo, PadMetadata } from '../shared/types.ts';
import { EntryScreen } from './components/EntryScreen.tsx';
import { PadWorkspace } from './components/PadWorkspace.tsx';
import { fetchCurrentSession } from './lib/api.ts';

function parsePadSlug(pathname: string): string | null {
  const match = pathname.match(/^\/p\/([A-Za-z0-9_-]{6,32})\/?$/);
  return match ? match[1] : null;
}

export default function App() {
  const [slugRoute, setSlugRoute] = useState<string | null>(() =>
    parsePadSlug(window.location.pathname),
  );
  const [bootstrapping, setBootstrapping] = useState<boolean>(() => !parsePadSlug(window.location.pathname));
  const [activePad, setActivePad] = useState<PadMetadata | null>(null);
  const [activeSession, setActiveSession] = useState<AnonymousSessionInfo | null>(null);
  const [justCreatedSecret, setJustCreatedSecret] = useState<string | null>(null);
  const [entryError, setEntryError] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      setSlugRoute(parsePadSlug(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Restore authenticated session on refresh when visiting /
  useEffect(() => {
    if (slugRoute) {
      setBootstrapping(false);
      return;
    }

    let cancelled = false;
    fetchCurrentSession()
      .then((res) => {
        if (cancelled) return;
        if (res.authenticated && res.pad && res.session) {
          setActivePad(res.pad);
          setActiveSession(res.session);
          window.history.replaceState({}, '', `/p/${res.pad.slug}`);
          setSlugRoute(res.pad.slug);
        }
      })
      .catch(() => {
        // stay on entry screen
      })
      .finally(() => {
        if (!cancelled) setBootstrapping(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slugRoute]);

  const handleAuthenticated = useCallback(
    (payload: {
      pad: PadMetadata;
      session: AnonymousSessionInfo;
      justCreatedSecretCode?: string;
    }) => {
      setEntryError(null);
      setActivePad(payload.pad);
      setActiveSession(payload.session);
      setJustCreatedSecret(payload.justCreatedSecretCode || null);
      window.history.pushState({}, '', `/p/${payload.pad.slug}`);
      setSlugRoute(payload.pad.slug);
    },
    [],
  );

  const handleExitToEntry = useCallback((message?: string) => {
    setActivePad(null);
    setActiveSession(null);
    setJustCreatedSecret(null);
    setEntryError(message || null);
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setSlugRoute(null);
  }, []);

  if (bootstrapping) {
    return (
      <div className="min-h-screen bg-white dark:bg-[#0B0F17] flex items-center justify-center">
        <Loader2 className="w-5 h-5 animate-spin text-blue-600 dark:text-blue-400" />
      </div>
    );
  }

  if (slugRoute) {
    return (
      <PadWorkspace
        key={slugRoute}
        slug={slugRoute}
        initialPad={activePad && activePad.slug === slugRoute ? activePad : null}
        initialSession={activeSession}
        initialSecretCode={justCreatedSecret}
        onExitToEntry={handleExitToEntry}
      />
    );
  }

  return <EntryScreen initialError={entryError} onAuthenticated={handleAuthenticated} />;
}
