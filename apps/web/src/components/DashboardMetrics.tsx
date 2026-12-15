import type { LiveDashboardSummary } from '../types/qa.ts';
import {
  ActivityIcon,
  AlertTriangleIcon,
  CheckCircleIcon,
  RefreshIcon,
} from './Icons.tsx';

interface DashboardMetricsProps {
  summary: LiveDashboardSummary;
  status: 'loading' | 'success' | 'error';
  onSelectMetric: (filter: 'all' | 'passed' | 'in-progress' | 'with-issues') => void;
}

export function DashboardMetrics({ summary, status, onSelectMetric }: DashboardMetricsProps) {
  const isLoading = status === 'loading';
  const isError = status === 'error';

  const cards = [
    {
      key: 'total',
      label: 'Total Audits',
      value: String(summary.totalRuns),
      hint: 'All website audits performed',
      iconClass: 'metric-icon--accent',
      icon: <ActivityIcon />,
    },
    {
      key: 'passed',
      label: 'Successful Audits',
      value: String(summary.passedRuns),
      hint: 'Audits completed successfully',
      iconClass: 'metric-icon--success',
      icon: <CheckCircleIcon />,
    },
    {
      key: 'in-progress',
      label: 'Audits In Progress',
      value: String(summary.inProgressRuns),
      hint: 'Currently analyzing websites',
      iconClass: 'metric-icon--warning',
      icon: <RefreshIcon />,
    },
    {
      key: 'failed',
      label: 'Audits With Issues',
      value: String(summary.failedRuns),
      hint: 'Audits that encountered problems',
      iconClass: 'metric-icon--danger',
      icon: <AlertTriangleIcon />,
    },
  ] as const;

  return (
    <section aria-label="Website audit metrics" className="summary-grid">
      {cards.map((card) => (
        <button type="button" key={card.key} className="metric-card metric-card-button" onClick={() => onSelectMetric(card.key === 'failed' ? 'with-issues' : card.key === 'in-progress' ? 'in-progress' : card.key === 'passed' ? 'passed' : 'all')} disabled={isLoading || isError}>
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
        </button>
      ))}
    </section>
  );
}






