import type { TestRun } from '../types/qa.ts';
import {
  extractHostname,
  formatTimestamp,
} from '../utils/format.ts';
import { PlusPlayIcon, RefreshIcon } from './Icons.tsx';
import { StatePanel } from './StatePanel.tsx';
import { TestStatusBadge } from './StatusBadge.tsx';

interface DashboardRecentAuditsProps {
  runs: readonly TestRun[];
  status: 'loading' | 'success' | 'error';
  isRefreshing: boolean;
  errorMessage: string | null;
  onRefresh: () => void;
  onSelectRun: (runId: string) => void;
  onViewAll: () => void;
  onAnalyzeWebsite: () => void;
}

export function DashboardRecentAudits({
  runs,
  status,
  isRefreshing,
  errorMessage,
  onRefresh,
  onSelectRun,
  onViewAll,
  onAnalyzeWebsite,
}: DashboardRecentAuditsProps) {
  const displayRuns = runs.slice(0, 10);
  const hasRuns = runs.length > 0;

  function renderBody() {
    if (status === 'loading') {
      return (
        <StatePanel
          variant="loading"
          title="Loading recent audits..."
          description="Please wait while we retrieve your website audits"
        />
      );
    }

    if (status === 'error' && runs.length === 0) {
      return (
        <StatePanel
          variant="error"
          title="Unable to load audits"
          description={
            errorMessage ?? 'Could not retrieve your recent website audits.'
          }
          actionLabel="Try Again"
          onAction={onRefresh}
        />
      );
    }

    if (runs.length === 0) {
      return (
        <StatePanel
          variant="empty"
          title="No audits yet"
          description="Start by analyzing your first website. AutoQA will automatically check for accessibility issues, broken links, and usability problems."
          actionLabel="Analyze a Website"
          onAction={onAnalyzeWebsite}
          icon={<PlusPlayIcon width={20} height={20} />}
        />
      );
    }

    return (
      <div className="audit-table-wrapper">
        <div className="table-scroll">
          <table className="audit-table">
            <thead>
              <tr>
                <th>URL</th>
                <th>Score</th>
                <th>Issues</th>
                <th>Severity</th>
                <th>Time</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {displayRuns.map((run) => {
                const findings = run.executionResult?.findingSummary;
                const issueCount = findings?.total ?? 0;
                const criticalCount = findings?.bySeverity?.critical ?? 0;
                const highCount = findings?.bySeverity?.high ?? 0;
                
                // Calculate a simple score (0-100) based on issues found
                const score = run.status === 'passed' 
                  ? Math.max(0, 100 - (issueCount * 2)) 
                  : 0;
                
                const severityLabel = criticalCount > 0 
                  ? 'Critical' 
                  : highCount > 0 
                    ? 'High' 
                    : issueCount > 0 
                      ? 'Medium' 
                      : 'None';

                return (
                  <tr
                    key={run.id}
                    className="clickable-row"
                    onClick={() => onSelectRun(run.id)}
                  >
                    <td>
                      <div className="audit-table-url-cell">
                        <span className="audit-table-url-primary">
                          {extractHostname(run.websiteUrl)}
                        </span>
                        <span className="audit-table-url-secondary mono">
                          {run.websiteUrl}
                        </span>
                      </div>
                    </td>
                    <td>
                      {run.status === 'passed' ? (
                        <span className={`audit-score ${score >= 80 ? 'audit-score--good' : score >= 60 ? 'audit-score--ok' : 'audit-score--poor'}`}>
                          {score}
                        </span>
                      ) : run.status === 'failed' ? (
                        <span className="audit-score audit-score--failed">—</span>
                      ) : (
                        <span className="audit-score audit-score--pending">—</span>
                      )}
                    </td>
                    <td>
                      <span className={`audit-issues ${issueCount > 0 ? 'audit-issues--has-issues' : ''}`}>
                        {issueCount}
                      </span>
                    </td>
                    <td>
                      <span className={`audit-severity audit-severity--${severityLabel.toLowerCase()}`}>
                        {severityLabel}
                      </span>
                    </td>
                    <td>
                      <span className="audit-time mono">
                        {formatTimestamp(run.createdAt)}
                      </span>
                    </td>
                    <td>
                      <TestStatusBadge status={run.status} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <section className="audit-table-section" aria-labelledby="recent-audits-heading">
      <div className="audit-table-header">
        <h2 id="recent-audits-heading" className="audit-table-title">
          Recent Website Audits
        </h2>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          {hasRuns && (
            <>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={onViewAll}
              >
                View All
              </button>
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
              </button>
            </>
          )}
        </div>
      </div>

      {status === 'error' && runs.length > 0 && errorMessage && (
        <div
          className="notice-box notice-box--error"
          role="alert"
          style={{ marginBottom: 16 }}
        >
          <p className="notice-detail">
            Could not refresh audits: {errorMessage}. Showing previously loaded data.
          </p>
        </div>
      )}

      {renderBody()}
    </section>
  );
}
