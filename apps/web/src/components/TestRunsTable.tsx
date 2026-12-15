import { useEffect, useMemo, useState } from 'react';
import type { TestRun, TestRunStatus } from '../types/qa.ts';
import {
  extractHostname,
  formatDuration,
  formatTimestamp,
} from '../utils/format.ts';
import { PlusPlayIcon, RefreshIcon, SearchIcon } from './Icons.tsx';
import { StatePanel } from './StatePanel.tsx';
import { DataProvenanceBadge, TestStatusBadge } from './StatusBadge.tsx';

interface TestRunsTableProps {
  runs: readonly TestRun[];
  status: 'loading' | 'success' | 'error';
  isRefreshing: boolean;
  errorMessage: string | null;
  onRefresh: () => void;
  onSelectRun: (runId: string) => void;
  onCreateNew?: () => void;
  onViewAll?: () => void;
  title?: string;
  subtitle?: string;
  maxRows?: number;
  showSearchAndFilters?: boolean;
  initialFilter?: 'all' | 'passed' | 'in-progress' | 'with-issues';
}

const STATUS_FILTERS: readonly {
  value: 'all' | TestRunStatus;
  label: string;
}[] = [
  { value: 'all', label: 'All' },
  { value: 'passed', label: 'Passed' },
  { value: 'running', label: 'Running' },
  { value: 'planned', label: 'Planned' },
  { value: 'planning', label: 'Planning' },
  { value: 'queued', label: 'Queued' },
  { value: 'failed', label: 'Failed' },
];

export function TestRunsTable({
  runs,
  status,
  isRefreshing,
  errorMessage,
  onRefresh,
  onSelectRun,
  onCreateNew,
  onViewAll,
  title = 'Test Runs',
  subtitle = 'Live test runs retrieved from GET /api/v1/test-runs',
  maxRows,
  showSearchAndFilters = true,
  initialFilter = 'all',
}: TestRunsTableProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | TestRunStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState(initialFilter);

  useEffect(() => {
    setCategoryFilter(initialFilter);
    setStatusFilter('all');
  }, [initialFilter]);

  const statusCounts = useMemo(() => {
    const counts: Record<'all' | TestRunStatus, number> = {
      all: runs.length,
      passed: 0,
      running: 0,
      planned: 0,
      planning: 0,
      queued: 0,
      failed: 0,
    };
    for (const run of runs) {
      counts[run.status] += 1;
    }
    return counts;
  }, [runs]);

  const filteredRuns = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = runs.filter((run) => {
      if (categoryFilter === 'passed' && run.status !== 'passed') return false;
      if (categoryFilter === 'in-progress' && !['queued', 'planning', 'planned', 'running'].includes(run.status)) return false;
      if (categoryFilter === 'with-issues' && !((run.status === 'passed' || run.status === 'failed') && (run.executionResult?.findingSummary?.total ?? 0) > 0)) return false;
      if (statusFilter !== 'all' && run.status !== statusFilter) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        run.id.toLowerCase().includes(query) ||
        run.websiteUrl.toLowerCase().includes(query) ||
        run.testGoal.toLowerCase().includes(query) ||
        (run.plannerOutput?.plan.plan_id.toLowerCase().includes(query) ??
          false) ||
        (run.error?.code.toLowerCase().includes(query) ?? false) ||
        (run.error?.message.toLowerCase().includes(query) ?? false)
      );
    });
    return typeof maxRows === 'number' ? list.slice(0, maxRows) : list;
  }, [runs, searchQuery, statusFilter, categoryFilter, maxRows]);

  function renderBody() {
    if (status === 'loading') {
      return (
        <StatePanel
          variant="loading"
          title="Fetching test runs from NestJS..."
          description="Requesting GET /api/v1/test-runs"
        />
      );
    }

    if (status === 'error' && runs.length === 0) {
      return (
        <StatePanel
          variant="error"
          title="Failed to load test runs"
          description={
            errorMessage ??
            'Unable to retrieve test runs from the NestJS API.'
          }
          actionLabel="Retry"
          onAction={onRefresh}
        />
      );
    }

    if (runs.length === 0) {
      return (
        <StatePanel
          variant="empty"
          title="No test runs recorded yet"
          description="Create a new test run to trigger NestJS validation, Django AI planning, and Playwright Chromium execution. Note: Milestone 4 stores runs in NestJS memory for the active API process."
          actionLabel={onCreateNew ? 'Create Test Plan' : 'Refresh'}
          onAction={onCreateNew ?? onRefresh}
          icon={onCreateNew ? <PlusPlayIcon width={20} height={20} /> : undefined}
        />
      );
    }

    if (filteredRuns.length === 0) {
      return (
        <StatePanel
          variant="empty"
          title="No test runs match your filters"
          description="Try clearing your search query or choosing a different status filter."
          actionLabel="Reset filters"
          onAction={() => {
            setSearchQuery('');
            setStatusFilter('all');
          }}
        />
      );
    }

    return (
      <div className="table-scroll">
        <table className="data-table">
          <thead>
            <tr>
              <th>Run ID</th>
              <th>Target URL</th>
              <th>Test Goal</th>
              <th>Status</th>
              <th>Execution / Plan</th>
              <th>Timestamps</th>
              <th style={{ textAlign: 'right' }}>Details</th>
            </tr>
          </thead>
          <tbody>
            {filteredRuns.map((run) => {
              const plan = run.plannerOutput?.plan;
              return (
                <tr
                  key={run.id}
                  className="clickable-row"
                  onClick={() => onSelectRun(run.id)}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectRun(run.id);
                    }
                  }}
                >
                  <td
                    className="mono"
                    style={{ fontWeight: 600 }}
                    title={run.id}
                  >
                    {run.id.slice(0, 8)}
                  </td>
                  <td>
                    <span className="cell-url" title={run.websiteUrl}>
                      {extractHostname(run.websiteUrl)}
                    </span>
                    <span className="field-hint mono">
                      {run.plannerOutput
                        ? `${run.plannerOutput.plannerMode} · ${run.plannerOutput.plan.plan_id}`
                        : run.error
                          ? run.error.code
                          : 'Awaiting planner'}
                    </span>
                  </td>
                  <td>
                    <span className="cell-goal" title={run.testGoal}>
                      {run.testGoal}
                    </span>
                    {run.error ? (
                      <span
                        className="field-hint"
                        style={{ color: '#fda4af' }}
                        title={run.error.message}
                      >
                        {run.error.message}
                      </span>
                    ) : null}
                  </td>
                  <td>
                    <TestStatusBadge status={run.status} />
                  </td>
                  <td className="mono">
                    {run.executionResult ? (
                      <div>
                        <span>
                          {run.executionResult.summary.passedSteps} passed ·{' '}
                          {run.executionResult.summary.failedSteps} failed ·{' '}
                          {run.executionResult.summary.skippedSteps} skipped
                        </span>
                        <div className="field-hint">
                          {formatDuration(run.executionResult.durationMs)}
                          {run.executionResult.httpStatus !== null
                            ? ` · HTTP ${run.executionResult.httpStatus}`
                            : ''}
                          {run.executionResult.findingSummary !== undefined
                            ? ` · ${run.executionResult.findingSummary.total} finding(s)`
                            : ''}
                        </div>
                      </div>
                    ) : run.status === 'running' ? (
                      <span style={{ color: '#7dd3fc' }}>
                        Executing in Chromium...
                      </span>
                    ) : plan ? (
                      <span>
                        {plan.estimated_steps} steps · {plan.assertions.length}{' '}
                        checks
                      </span>
                    ) : run.error ? (
                      <span style={{ color: '#fda4af' }}>Failed</span>
                    ) : (
                      <span style={{ color: 'var(--text-muted)' }}>
                        Pending
                      </span>
                    )}
                  </td>
                  <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                    <div>{formatTimestamp(run.createdAt)}</div>
                    <div className="field-hint">
                      {run.completedAt
                        ? `Done ${formatTimestamp(run.completedAt)}`
                        : run.plannedAt
                          ? `Planned ${formatTimestamp(run.plannedAt)}`
                          : run.failedAt
                            ? `Failed ${formatTimestamp(run.failedAt)}`
                            : `Updated ${formatTimestamp(run.updatedAt)}`}
                    </div>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectRun(run.id);
                      }}
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  return (
    <section className="panel" aria-labelledby="live-runs-heading">
      <div className="panel-header">
        <div className="panel-title-group">
          <div className="panel-title-row">
            <h2 id="live-runs-heading" className="panel-title">
              {title}
            </h2>
            <DataProvenanceBadge />
          </div>
          <p className="panel-subtitle">{subtitle}</p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {onViewAll && runs.length > 0 ? (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={onViewAll}
            >
              View All ({runs.length})
            </button>
          ) : null}

          {onCreateNew ? (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={onCreateNew}
            >
              <PlusPlayIcon />
              New Test
            </button>
          ) : null}

          <button
            type="button"
            className="btn btn--sm"
            onClick={onRefresh}
            disabled={status === 'loading' || isRefreshing}
          >
            <RefreshIcon
              className={
                status === 'loading' || isRefreshing ? 'spinner' : undefined
              }
            />
            Refresh
          </button>
        </div>
      </div>

      {status === 'error' && runs.length > 0 && errorMessage ? (
        <div
          className="notice-box notice-box--error"
          role="alert"
          style={{ margin: '14px 20px 0' }}
        >
          <p className="notice-detail">
            Could not refresh runs from NestJS: {errorMessage}. Showing last
            loaded runs below.
          </p>
        </div>
      ) : null}

      {showSearchAndFilters && status !== 'loading' && runs.length > 0 ? (
        <div className="table-toolbar">
          <div className="search-box">
            <span className="input-leading-icon">
              <SearchIcon />
            </span>
            <input
              type="search"
              aria-label="Search test runs"
              placeholder="Filter by run ID, URL, goal, or plan..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="input-control search-input"
            />
          </div>

          <div
            className="filter-pills"
            role="group"
            aria-label="Filter by status"
          >
            {STATUS_FILTERS.map((filter) => (
              <button
                key={filter.value}
                type="button"
                className={`filter-pill${
                  statusFilter === filter.value ? ' filter-pill--active' : ''
                }`}
                onClick={() => setStatusFilter(filter.value)}
              >
                {filter.label} ({statusCounts[filter.value]})
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {renderBody()}
    </section>
  );
}


