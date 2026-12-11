import type {
  LiveDashboardSummary,
} from '../types/qa.ts';
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  RefreshIcon,
} from './Icons.tsx';

interface SummaryCardsProps {
  summary: LiveDashboardSummary;
  status: 'loading' | 'success' | 'error';
}

export function SummaryCards({ summary, status }: SummaryCardsProps) {
  const isLoading = status === 'loading';
  const isError = status === 'error';

  const cards = [
    {
      key: 'total',
      label: 'Total Test Runs',
      value: String(summary.totalRuns),
      hint: 'From GET /api/v1/test-runs',
      iconClass: 'metric-icon--accent',
      icon: <ActivityIcon />,
    },
    {
      key: 'passed',
      label: 'Passed Runs',
      value: String(summary.passedRuns),
      hint: 'Playwright checks passed',
      iconClass: 'metric-icon--success',
      icon: <CheckCircleIcon />,
    },
    {
      key: 'in-progress',
      label: 'Queued / Running',
      value: String(summary.inProgressRuns),
      hint: 'Active planning or execution',
      iconClass: 'metric-icon--warning',
      icon: <RefreshIcon />,
    },
    {
      key: 'failed',
      label: 'Failed Runs',
      value: String(summary.failedRuns),
      hint: 'Planner or execution failures',
      iconClass: 'metric-icon--danger',
      icon: <AlertTriangleIcon />,
    },
  ] as const;

  return (
    <section aria-label="Live test run metrics" className="summary-grid">
      {cards.map((card) => (
        <article key={card.key} className="metric-card">
          <div className="metric-card-top">
            <span className="metric-label">{card.label}</span>
            <div className={`metric-icon ${card.iconClass}`}>{card.icon}</div>
          </div>

          {isLoading ? (
            <span
              className="skeleton-line"
              style={{ height: 32, width: '42%' }}
            />
          ) : isError ? (
            <div className="metric-value mono" style={{ color: '#fda4af' }}>
              —
            </div>
          ) : (
            <div className="metric-value mono">{card.value}</div>
          )}

          <div className="metric-footer">
            <span>{isError ? 'Failed to load' : card.hint}</span>
          </div>
        </article>
      ))}
    </section>
  );
}
