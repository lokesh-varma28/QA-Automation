import type {
  ActionRiskLevel,
  FindingClassification,
  FindingSeverity,
  TestRunStatus,
} from '../types/qa.ts';

const LIVE_STATUS_LABELS: Record<TestRunStatus, string> = {
  queued: 'Queued',
  planning: 'Planning',
  planned: 'Planned',
  running: 'Running',
  passed: 'Passed',
  failed: 'Failed',
};

const LIVE_STATUS_CLASS: Record<TestRunStatus, string> = {
  queued: 'queued',
  planning: 'running',
  planned: 'planned',
  running: 'running',
  passed: 'passed',
  failed: 'failed',
};

const SEVERITY_LABELS: Record<FindingSeverity, string> = {
  critical: 'Critical',
  high: 'High',
  medium: 'Medium',
  low: 'Low',
  info: 'Info',
};

export function TestStatusBadge({ status }: { status: TestRunStatus }) {
  const showPulse = status === 'planning' || status === 'running';
  return (
    <span className={`badge badge--${LIVE_STATUS_CLASS[status]}`}>
      <span
        className={`status-dot${showPulse ? ' status-dot--pulse' : ''}`}
        aria-hidden="true"
      />
      {LIVE_STATUS_LABELS[status]}
    </span>
  );
}

export function SeverityBadge({
  severity,
}: {
  severity: FindingSeverity;
}) {
  const variant =
    severity === 'critical' || severity === 'high'
      ? 'failed'
      : severity === 'medium'
        ? 'queued'
        : severity === 'low'
          ? 'planned'
          : 'neutral';
  return (
    <span className={`badge badge--${variant}`}>
      {SEVERITY_LABELS[severity]}
    </span>
  );
}

export function FindingClassificationBadge({
  classification,
}: {
  classification: FindingClassification;
}) {
  if (classification === 'confirmed-defect') {
    return <span className="badge badge--failed">Confirmed Defect</span>;
  }
  if (classification === 'navigation-failure') {
    return <span className="badge badge--failed">Navigation Failure</span>;
  }
  if (classification === 'validation-failure') {
    return <span className="badge badge--queued">Validation Failure</span>;
  }
  return <span className="badge badge--queued">Accessibility Warning</span>;
}

export function RiskLevelBadge({ riskLevel }: { riskLevel: ActionRiskLevel }) {
  if (riskLevel === 'READ_ONLY') {
    return <span className="badge badge--planned mono">READ_ONLY</span>;
  }
  if (riskLevel === 'REVERSIBLE') {
    return <span className="badge badge--queued mono">REVERSIBLE</span>;
  }
  return (
    <span className="badge badge--failed mono">DESTRUCTIVE_OR_EXTERNAL</span>
  );
}

export function DataProvenanceBadge() {
  return (
    <span
      className="badge badge--live"
      title="Data from API"
    >
      <span className="status-dot" aria-hidden="true" />
      Live API
    </span>
  );
}
