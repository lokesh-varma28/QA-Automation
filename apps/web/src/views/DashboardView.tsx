import { useState } from 'react';
import { DashboardMetrics } from '../components/DashboardMetrics.tsx';
import { DashboardRecentAudits } from '../components/DashboardRecentAudits.tsx';
import type {
  NavRoute,
  TestRun,
} from '../types/qa.ts';
import { computeLiveDashboardSummary } from '../utils/format.ts';
import { 
  validateTestGoal, 
  normalizeAndValidateUrl 
} from '../utils/format.ts';
import { createTestRun } from '../services/api.ts';
import { GlobeIcon, ReportsIcon } from '../components/Icons.tsx';

interface DashboardViewProps {
  runs: readonly TestRun[];
  runsStatus: 'loading' | 'success' | 'error';
  runsRefreshing: boolean;
  runsError: string | null;
  onRefreshRuns: () => void;
  onSelectRun: (runId: string) => void;
  onNavigate: (route: NavRoute) => void;
  onSelectMetric: (filter: 'all' | 'passed' | 'in-progress' | 'with-issues') => void;
}

export function DashboardView({
  runs,
  runsStatus,
  runsRefreshing,
  runsError,
  onRefreshRuns,
  onSelectRun,
  onNavigate,
  onSelectMetric,
}: DashboardViewProps) {
  const liveSummary = computeLiveDashboardSummary(runs);
  
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleAnalyze = async () => {
    setUrlError(null);

    const validation = normalizeAndValidateUrl(websiteUrl);
    if (!validation.valid) {
      setUrlError(validation.error);
      return;
    }

    const goalValidation = validateTestGoal('Automated quality audit of website');
    if (!goalValidation.valid) {
      return;
    }

    setIsSubmitting(true);
    try {
      const run = await createTestRun({
        websiteUrl: validation.normalizedUrl,
        testGoal: goalValidation.trimmedGoal,
      });
      
      setWebsiteUrl('');
      onRefreshRuns();
      onSelectRun(run.id);
    } catch (error) {
      setUrlError(error instanceof Error ? error.message : 'Failed to create audit');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !isSubmitting) {
      void handleAnalyze();
    }
  };

  // Calculate severity distribution
  const severityData = runs.reduce((acc, run) => {
    if ((run.status === 'passed' || run.status === 'failed') && run.executionResult?.findingSummary) {
      const { bySeverity } = run.executionResult.findingSummary;
      acc.critical += bySeverity.critical || 0;
      acc.high += bySeverity.high || 0;
      acc.medium += bySeverity.medium || 0;
      acc.low += bySeverity.low || 0;
    }
    return acc;
  }, { critical: 0, high: 0, medium: 0, low: 0 });

  const totalIssues = severityData.critical + severityData.high + severityData.medium + severityData.low;

  return (
    <>
      {/* Dashboard Header */}
      <div className="dashboard-header-new">
        <div>
          <h1 className="dashboard-main-title">Dashboard</h1>
          <p className="dashboard-main-subtitle">Monitor your website quality and audit history</p>
        </div>
        <div className="dashboard-date-filter">
          <select className="filter-select">
            <option>Last 7 days</option>
            <option>Last 30 days</option>
            <option>Last 90 days</option>
            <option>All time</option>
          </select>
        </div>
      </div>

      {/* Website Audit Input Section */}
      <section className="audit-input-section">
        <h2 className="audit-input-title">Website Audit</h2>
        <div className="audit-input-row">
          <div className="audit-input-wrapper">
            <div className="audit-input-with-icon">
              <span className="audit-input-icon">
                <GlobeIcon />
              </span>
              <input
                type="text"
                className="audit-url-input"
                placeholder="Enter website URL (e.g., https://www.example.com)"
                value={websiteUrl}
                onChange={(e) => {
                  setWebsiteUrl(e.target.value);
                  setUrlError(null);
                }}
                onKeyDown={handleKeyDown}
                disabled={isSubmitting}
              />
            </div>
            {urlError && <div className="audit-input-error">{urlError}</div>}
          </div>
          <button
            type="button"
            className="btn btn--primary btn--analyze"
            onClick={handleAnalyze}
            disabled={isSubmitting || !websiteUrl.trim()}
          >
            {isSubmitting ? 'Analyzing...' : 'Analyze'}
          </button>
          <button
            type="button"
            className="btn btn--secondary"
            onClick={() => onNavigate('reports')}
          >
            <ReportsIcon />
            View Reports
          </button>
        </div>
      </section>

      {/* Overview Metrics */}
      <DashboardMetrics summary={liveSummary} status={runsStatus} onSelectMetric={onSelectMetric} />

      {/* Main Content Grid - Recent Audits + Sidebar Panels */}
      <div className="dashboard-main-grid">
        {/* Recent Website Audits Table */}
        <div className="dashboard-main-content">
          <DashboardRecentAudits
            runs={runs}
            status={runsStatus}
            isRefreshing={runsRefreshing}
            errorMessage={runsError}
            onRefresh={onRefreshRuns}
            onSelectRun={onSelectRun}
            onViewAll={() => onNavigate('history')}
            onAnalyzeWebsite={() => onNavigate('new-test')}
          />
        </div>

        {/* Right Sidebar Panels */}
        <aside className="dashboard-sidebar-panels">
          {/* Issues by Severity */}
          <section className="sidebar-panel">
            <h3 className="sidebar-panel-title">Issues by Severity</h3>
            <div className="severity-chart-wrapper">
              {totalIssues > 0 ? (
                <>
                  <div className="donut-chart-placeholder">
                    <svg viewBox="0 0 120 120" className="donut-chart">
                      <circle
                        cx="60"
                        cy="60"
                        r="50"
                        fill="none"
                        stroke="var(--danger)"
                        strokeWidth="20"
                        strokeDasharray={`${(severityData.critical / totalIssues) * 314} 314`}
                        transform="rotate(-90 60 60)"
                      />
                      <circle
                        cx="60"
                        cy="60"
                        r="50"
                        fill="none"
                        stroke="var(--warning)"
                        strokeWidth="20"
                        strokeDasharray={`${(severityData.high / totalIssues) * 314} 314`}
                        strokeDashoffset={`-${(severityData.critical / totalIssues) * 314}`}
                        transform="rotate(-90 60 60)"
                      />
                      <circle
                        cx="60"
                        cy="60"
                        r="50"
                        fill="none"
                        stroke="var(--info)"
                        strokeWidth="20"
                        strokeDasharray={`${(severityData.medium / totalIssues) * 314} 314`}
                        strokeDashoffset={`-${((severityData.critical + severityData.high) / totalIssues) * 314}`}
                        transform="rotate(-90 60 60)"
                      />
                      <circle
                        cx="60"
                        cy="60"
                        r="50"
                        fill="none"
                        stroke="var(--text-muted)"
                        strokeWidth="20"
                        strokeDasharray={`${(severityData.low / totalIssues) * 314} 314`}
                        strokeDashoffset={`-${((severityData.critical + severityData.high + severityData.medium) / totalIssues) * 314}`}
                        transform="rotate(-90 60 60)"
                      />
                      <text x="60" y="60" textAnchor="middle" dy="0.3em" className="donut-center-text">
                        {totalIssues}
                      </text>
                    </svg>
                  </div>
                  <div className="severity-legend">
                    <div className="severity-legend-item">
                      <span className="severity-dot severity-dot--critical"></span>
                      <span className="severity-label">Critical</span>
                      <span className="severity-count">{severityData.critical}</span>
                    </div>
                    <div className="severity-legend-item">
                      <span className="severity-dot severity-dot--high"></span>
                      <span className="severity-label">High</span>
                      <span className="severity-count">{severityData.high}</span>
                    </div>
                    <div className="severity-legend-item">
                      <span className="severity-dot severity-dot--medium"></span>
                      <span className="severity-label">Medium</span>
                      <span className="severity-count">{severityData.medium}</span>
                    </div>
                    <div className="severity-legend-item">
                      <span className="severity-dot severity-dot--low"></span>
                      <span className="severity-label">Low</span>
                      <span className="severity-count">{severityData.low}</span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="sidebar-empty-state">
                  <p className="sidebar-empty-text">No issues found yet</p>
                  <p className="sidebar-empty-hint">Run an audit to see severity distribution</p>
                </div>
              )}
            </div>
          </section>

          {/* Top Issue Types */}
          <section className="sidebar-panel">
            <h3 className="sidebar-panel-title">Top Issue Types</h3>
            <div className="top-issues-list">
              {runs.length > 0 && runs.some(r => r.executionResult?.findings) ? (
                (() => {
                  const issueTypeMap = new Map<string, number>();
                  runs.forEach(run => {
                    run.executionResult?.findings?.forEach(finding => {
                      const count = issueTypeMap.get(finding.category) || 0;
                      issueTypeMap.set(finding.category, count + 1);
                    });
                  });
                  const sortedIssues = Array.from(issueTypeMap.entries())
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 5);
                  
                  return sortedIssues.map(([type, count]) => (
                    <div key={type} className="top-issue-item">
                      <span className="top-issue-name">{type.replace('-', ' ')}</span>
                      <span className="top-issue-count">{count}</span>
                    </div>
                  ));
                })()
              ) : (
                <div className="sidebar-empty-state">
                  <p className="sidebar-empty-text">No issues found yet</p>
                  <p className="sidebar-empty-hint">Run an audit to see common issues</p>
                </div>
              )}
            </div>
          </section>

          {/* API Health Indicator */}
          <section className="sidebar-panel sidebar-panel--health">
            <h3 className="sidebar-panel-title">API Health</h3>
            <div className="api-health-status">
              <div className="api-health-row">
                <span className="api-health-label">Status</span>
                <span className="api-health-value api-health-value--healthy">Healthy</span>
              </div>
              <div className="api-health-row">
                <span className="api-health-label">Response Time</span>
                <span className="api-health-value mono">&lt; 100ms</span>
              </div>
              <div className="api-health-row">
                <span className="api-health-label">Total Audits</span>
                <span className="api-health-value mono">{runs.length}</span>
              </div>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}



