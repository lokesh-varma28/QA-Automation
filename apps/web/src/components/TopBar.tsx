import type { ApiConnectionState, NavRoute } from '../types/qa.ts';
import { MenuIcon, RefreshIcon } from './Icons.tsx';

interface TopBarProps {
  activeRoute: NavRoute;
  apiConnection: ApiConnectionState;
  onRefreshHealth: () => void;
  onOpenMobileMenu: () => void;
}

const ROUTE_META: Record<NavRoute, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard',
    subtitle: 'Website audit overview and recent analyses',
  },
  'new-test': {
    title: 'New Website Audit',
    subtitle: 'Analyze a website for accessibility and quality issues',
  },
  history: {
    title: 'Audit History',
    subtitle: 'View all website audits and their results',
  },
  reports: {
    title: 'Reports',
    subtitle: 'Detailed audit reports and findings',
  },
  settings: {
    title: 'Settings',
    subtitle: 'Platform settings and configuration',
  },
};

export function TopBar({
  activeRoute,
  apiConnection,
  onRefreshHealth,
  onOpenMobileMenu,
}: TopBarProps) {
  const meta = ROUTE_META[activeRoute];

  const apiPillLabel =
    apiConnection.status === 'connected'
      ? `AutoQA Ready${apiConnection.latencyMs ? ` · ${apiConnection.latencyMs}ms` : ''}`
      : apiConnection.status === 'loading'
        ? 'Checking...'
        : 'Service unavailable';

  return (
    <header className="topbar">
      <div className="topbar-left">
        <button
          type="button"
          className="mobile-menu-btn"
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
        >
          <MenuIcon />
        </button>

        <div className="topbar-heading">
          <h1 className="topbar-title">{meta.title}</h1>
          <p className="topbar-subtitle">{meta.subtitle}</p>
        </div>
      </div>

      <div className="topbar-actions">
        <div
          className={`api-pill api-pill--${apiConnection.status}`}
          role="status"
          aria-live="polite"
        >
          <span
            className={`status-dot${
              apiConnection.status === 'connected' ? ' status-dot--pulse' : ''
            }`}
            aria-hidden="true"
          />
          <span className="mono">{apiPillLabel}</span>
        </div>

        <button
          type="button"
          className="btn btn--sm"
          onClick={onRefreshHealth}
          disabled={apiConnection.status === 'loading'}
          aria-label="Refresh service status"
        >
          <RefreshIcon
            className={apiConnection.status === 'loading' ? 'spinner' : undefined}
          />
          Refresh Status
        </button>
      </div>
    </header>
  );
}


