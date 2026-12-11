import type { ReactNode } from 'react';
import type { ApiConnectionState, NavRoute } from '../types/qa.ts';
import {
  BrandShieldIcon,
  CloseIcon,
  DashboardIcon,
  HistoryIcon,
  ReportsIcon,
  SettingsIcon,
} from './Icons.tsx';

interface SidebarProps {
  activeRoute: NavRoute;
  onNavigate: (route: NavRoute) => void;
  apiConnection: ApiConnectionState;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  liveRunCount: number;
}

const NAV_ITEMS: readonly {
  route: NavRoute;
  label: string;
  icon: ReactNode;
}[] = [
  { route: 'dashboard', label: 'Dashboard', icon: <DashboardIcon /> },
  { route: 'history', label: 'Website Audits', icon: <HistoryIcon /> },
  { route: 'reports', label: 'Reports', icon: <ReportsIcon /> },
  { route: 'settings', label: 'Settings', icon: <SettingsIcon /> },
];

export function Sidebar({
  activeRoute,
  onNavigate,
  apiConnection,
  isOpenMobile,
  onCloseMobile,
  liveRunCount,
}: SidebarProps) {
  function handleSelect(route: NavRoute) {
    onNavigate(route);
    onCloseMobile();
  }

  const healthLabel =
    apiConnection.status === 'connected'
      ? 'Healthy'
      : apiConnection.status === 'loading'
        ? 'Checking...'
        : 'Offline';

  return (
    <>
      {isOpenMobile ? (
        <div
          className="sidebar-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
        />
      ) : null}

      <aside
        className={`sidebar${isOpenMobile ? ' sidebar--open' : ''}`}
        aria-label="Primary navigation"
      >
        <div className="sidebar-header">
          <div className="brand-lockup">
            <div className="brand-icon">
              <BrandShieldIcon />
            </div>
            <div className="brand-text">
              <span className="brand-name">AutoQA</span>
              <span className="brand-tag">Autonomous QA Platform</span>
            </div>
          </div>

          <button
            type="button"
            className="sidebar-close-btn"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="sidebar-section-label">Workspace</div>
        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => {
            const isActive = activeRoute === item.route;
            return (
              <button
                key={item.route}
                type="button"
                className={`nav-item${isActive ? ' nav-item--active' : ''}`}
                onClick={() => handleSelect(item.route)}
                aria-current={isActive ? 'page' : undefined}
              >
                <span className="nav-item-icon">{item.icon}</span>
                <span>{item.label}</span>
                {item.route === 'history' && liveRunCount > 0 ? (
                  <span className="nav-item-badge">{liveRunCount}</span>
                ) : null}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-health-card">
            <div className="sidebar-health-row">
              <span className="sidebar-health-title">NestJS API</span>
              <span
                className={`api-pill api-pill--${apiConnection.status}`}
                style={{ padding: '2px 8px', fontSize: 11 }}
              >
                <span
                  className={`status-dot${
                    apiConnection.status === 'connected'
                      ? ' status-dot--pulse'
                      : ''
                  }`}
                  aria-hidden="true"
                />
                {healthLabel}
              </span>
            </div>
            <div className="sidebar-health-meta mono">
              {apiConnection.data
                ? `${apiConnection.data.application} v${apiConnection.data.version}`
                : 'GET /api/v1/health'}
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
