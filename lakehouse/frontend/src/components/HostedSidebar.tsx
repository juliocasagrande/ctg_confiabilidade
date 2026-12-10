import { useEffect, useRef } from 'react';
import type { CtgHostSession, SupervisoryTab } from '../types/industrial';
import { LAKEHOUSE_SUBPAGES } from '../utils/lakehouseRoutes';

const sidebarScript = '/js/sidebar.mjs?v=1';
const sessionScript = '/js/auth-session.js?v=20261210-sidebar';
const sidebarStyle = '/css/sidebar.css?v=1';

interface HostedSidebarProps {
  session: CtgHostSession | null;
  tab: SupervisoryTab;
  onChangeTab: (tab: SupervisoryTab) => void;
  onToggleTheme: () => void;
}

export function HostedSidebar({ session, tab, onChangeTab, onToggleTheme }: HostedSidebarProps) {
  const element = useRef<HTMLElement>(null);
  const syncRoute = useRef<() => void>();
  const toggleTheme = useRef(onToggleTheme);

  useEffect(() => {
    toggleTheme.current = onToggleTheme;
  }, [onToggleTheme]);

  useEffect(() => {
    const sidebar = element.current;
    if (!sidebar) return;
    if (!document.querySelector('link[href="' + sidebarStyle + '"]')) {
      const stylesheet = document.createElement('link');
      stylesheet.rel = 'stylesheet';
      stylesheet.href = sidebarStyle;
      document.head.append(stylesheet);
    }

    let active = true;
    let dispose: (() => void) | undefined;
    void Promise.all([
      import(/* @vite-ignore */ sidebarScript),
      import(/* @vite-ignore */ sessionScript),
    ]).then(([{ mountSidebar, syncSidebarRoute }, { initializeAuthenticatedPage }]) => {
      if (!active) return;
      dispose = mountSidebar(sidebar, {
        onToggleTheme: () => toggleTheme.current(),
        onNavigate: (pathname: string) => {
          const page = Object.values(LAKEHOUSE_SUBPAGES).find((entry) => entry.path === pathname);
          if (!page) return false;
          onChangeTab(page.tab);
          return true;
        },
      });
      syncRoute.current = () => syncSidebarRoute(sidebar);
      return initializeAuthenticatedPage(session);
    }).catch((error: unknown) => {
      if (active) console.error('Falha ao inicializar a navegação CTG.', error);
    });

    return () => {
      active = false;
      dispose?.();
      syncRoute.current = undefined;
    };
  }, [session, onChangeTab]);

  useEffect(() => {
    syncRoute.current?.();
  }, [tab]);

  return <aside id="sidebar" className="sidebar print:hidden" ref={element} />;
}
