import { useCallback, useEffect, useState } from 'react';
import './App.css';
import { RunDetailModal } from './components/RunDetailModal.tsx';
import { Sidebar } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { useApiHealth } from './hooks/useApiHealth.ts';
import { useTestRuns } from './hooks/useTestRuns.ts';
import type {
  NavRoute,
  TestRun,
} from './types/qa.ts';
import { DashboardView } from './views/DashboardView.tsx';
import { NewTestView } from './views/NewTestView.tsx';
import { ReportsView } from './views/ReportsView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { TestHistoryView } from './views/TestHistoryView.tsx';

type AuditListFilter = 'all' | 'passed' | 'in-progress' | 'with-issues';

const VALID_ROUTES: readonly NavRoute[] = [
  'dashboard',
  'new-test',
  'history',
  'reports',
  'settings',
];

function parseHashState(): { route: NavRoute; runId: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  if (raw.startsWith('test-runs/')) {
    const encodedId = raw.slice('test-runs/'.length).trim();
    if (encodedId) {
      try {
        return { route: 'history', runId: decodeURIComponent(encodedId) };
      } catch {
        return { route: 'history', runId: encodedId };
      }
    }
  }
  const route = raw as NavRoute;
  return {
    route: VALID_ROUTES.includes(route) ? route : 'dashboard',
    runId: null,
  };
}

export function App() {
  const [initialHash] = useState(() => parseHashState());
  const [activeRoute, setActiveRoute] = useState<NavRoute>(initialHash.route);
  const [historyFilter, setHistoryFilter] = useState<AuditListFilter>('all');
  const [autoPollHealth, setAutoPollHealth] = useState(true);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    initialHash.runId,
  );
  const [activeAuditRunId, setActiveAuditRunId] = useState<string | null>(null);

  const { connection, refresh: refreshHealth } = useApiHealth(autoPollHealth);
  const {
    runs,
    total,
    status: runsStatus,
    isRefreshing: runsRefreshing,
    errorMessage: runsError,
    refresh: refreshRuns,
    upsertRun,
  } = useTestRuns();

  useEffect(() => {
    function handleHashChange() {
      const parsed = parseHashState();
      setActiveRoute(parsed.route);
      if (parsed.runId !== null) {
        setSelectedRunId(parsed.runId);
      }
    }
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigateTo = useCallback(
    (route: NavRoute) => {
      setActiveRoute(route);
      const nextHash = route === 'dashboard' ? '' : `#/${route}`;
      if (window.location.hash !== nextHash) {
        window.history.replaceState(
          null,
          '',
          nextHash || window.location.pathname,
        );
      }
      if (route === 'dashboard' || route === 'history') {
        void refreshRuns({ background: true });
      }
    },
    [refreshRuns],
  );

  const handleSelectMetric = useCallback((filter: AuditListFilter) => {
    setHistoryFilter(filter);
    navigateTo('history');
  }, [navigateTo]);

  const handleRunCreated = useCallback(
    (run: TestRun) => {
      setActiveAuditRunId(run.id);
      upsertRun(run);
      void refreshRuns({ background: true });
    },
    [upsertRun, refreshRuns],
  );

  useEffect(() => {
    if (!activeAuditRunId) {
      return;
    }

    const activeRun = runs.find((run) => run.id === activeAuditRunId);
    if (activeRun?.status !== 'passed' && activeRun?.status !== 'failed') {
      return;
    }

    setSelectedRunId(activeAuditRunId);
    setActiveAuditRunId(null);
  }, [runs, activeAuditRunId]);

  const handleOpenRunDetails = useCallback((runId: string) => {
    setSelectedRunId(runId);
  }, []);

  const handleCloseRunDetails = useCallback(() => {
    setSelectedRunId(null);
    if (window.location.hash.startsWith('#/test-runs/')) {
      const fallbackHash =
        activeRoute === 'dashboard' ? '' : `#/${activeRoute}`;
      window.history.replaceState(
        null,
        '',
        fallbackHash || window.location.pathname,
      );
    }
  }, [activeRoute]);

  const handleRefreshRuns = useCallback(() => {
    void refreshRuns({ background: runs.length > 0 });
  }, [refreshRuns, runs.length]);

  return (
    <div className="app-shell">
      <Sidebar
        activeRoute={activeRoute}
        onNavigate={navigateTo}
        apiConnection={connection}
        isOpenMobile={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        liveRunCount={total}
      />

      <div className="main-column">
        <TopBar
          activeRoute={activeRoute}
          apiConnection={connection}
          onRefreshHealth={() => void refreshHealth()}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
        />

        <main className="page-content">
          {activeRoute === 'dashboard' ? (
            <DashboardView
              runs={runs}
              runsStatus={runsStatus}
              runsRefreshing={runsRefreshing}
              runsError={runsError}
              onRefreshRuns={handleRefreshRuns}
              onSelectRun={handleOpenRunDetails}
              onNavigate={navigateTo}
              onSelectMetric={handleSelectMetric}
            />
          ) : null}

          {activeRoute === 'new-test' ? (
            <NewTestView
              apiConnection={connection}
              onRefreshHealth={refreshHealth}
              onRunCreated={handleRunCreated}
              isAuditActive={activeAuditRunId !== null}
              onSelectRun={handleOpenRunDetails}
              onNavigate={navigateTo}
            />
          ) : null}

          {activeRoute === 'history' ? (
            <TestHistoryView
              runs={runs}
              runsStatus={runsStatus}
              runsRefreshing={runsRefreshing}
              runsError={runsError}
              onRefreshRuns={handleRefreshRuns}
              onSelectRun={handleOpenRunDetails}
              onNavigate={navigateTo}
              initialFilter={historyFilter}
            />
          ) : null}

          {activeRoute === 'reports' ? (
            <ReportsView
              runs={runs}
              runsStatus={runsStatus}
              onNavigate={navigateTo}
            />
          ) : null}

          {activeRoute === 'settings' ? (
            <SettingsView
              apiConnection={connection}
              onRefreshHealth={refreshHealth}
              autoPollHealth={autoPollHealth}
              onToggleAutoPoll={setAutoPollHealth}
            />
          ) : null}
        </main>
      </div>

      <RunDetailModal
        runId={selectedRunId}
        onClose={handleCloseRunDetails}
      />
    </div>
  );
}

export default App;




