import { TestRunsTable } from '../components/TestRunsTable.tsx';
import type { NavRoute, TestRun } from '../types/qa.ts';

interface TestHistoryViewProps {
  runs: readonly TestRun[];
  runsStatus: 'loading' | 'success' | 'error';
  runsRefreshing: boolean;
  runsError: string | null;
  onRefreshRuns: () => void;
  onSelectRun: (runId: string) => void;
  onNavigate: (route: NavRoute) => void;
  initialFilter: 'all' | 'passed' | 'in-progress' | 'with-issues';
}

export function TestHistoryView({
  runs,
  runsStatus,
  runsRefreshing,
  runsError,
  onRefreshRuns,
  onSelectRun,
  onNavigate,
  initialFilter,
}: TestHistoryViewProps) {
  return (
    <TestRunsTable
      runs={runs}
      status={runsStatus}
      isRefreshing={runsRefreshing}
      errorMessage={runsError}
      onRefresh={onRefreshRuns}
      onSelectRun={onSelectRun}
      onCreateNew={() => onNavigate('new-test')}
      title="Audit History"
      subtitle="All website audits with their results, findings, and execution details."
      initialFilter={initialFilter}
      showSearchAndFilters
    />
  );
}



