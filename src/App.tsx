import { useCallback, useEffect, useState } from 'react';
import { LandingPage } from './components/LandingPage.tsx';
import { PadWorkspace } from './components/PadWorkspace.tsx';

function parseRoute(pathname: string): { view: 'landing' } | { view: 'pad'; slug: string } {
  const match = pathname.match(/^\/p\/([A-Za-z0-9_-]{6,32})\/?$/);
  if (match) {
    return { view: 'pad', slug: match[1] };
  }
  return { view: 'landing' };
}

export default function App() {
  const [route, setRoute] = useState(() => parseRoute(window.location.pathname));

  useEffect(() => {
    const onPopState = () => {
      setRoute(parseRoute(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateToPad = useCallback((slug: string) => {
    const targetPath = `/p/${slug}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
    }
    setRoute({ view: 'pad', slug });
    window.scrollTo({ top: 0 });
  }, []);

  const navigateHome = useCallback(() => {
    if (window.location.pathname !== '/') {
      window.history.pushState({}, '', '/');
    }
    setRoute({ view: 'landing' });
    window.scrollTo({ top: 0 });
  }, []);

  if (route.view === 'pad') {
    return <PadWorkspace key={route.slug} slug={route.slug} onNavigateHome={navigateHome} />;
  }

  return <LandingPage onNavigatePad={navigateToPad} />;
}
