import {
  HistoryIcon,
  PlusPlayIcon,
  ReportsIcon,
} from '../components/Icons.tsx';
import { DataProvenanceBadge } from '../components/StatusBadge.tsx';
import type { NavRoute, TestRun } from '../types/qa.ts';
import { computeLiveDashboardSummary } from '../utils/format.ts';

interface ReportsViewProps {
  runs: readonly TestRun[];
  runsStatus: 'loading' | 'success' | 'error';
  onNavigate: (route: NavRoute) => void;
}

const REPORT_CAPABILITY_STATUS = [
  {
    capability: 'Test Plan Generation',
    endpoint: 'POST /api/v1/test-runs -> POST /api/v1/planner/plan/',
    status: 'live' as const,
    detail:
      'Active in Milestone 4. Generates structured baseline steps and assertions.',
  },
  {
    capability: 'Test Run Status & Plan Inspection',
    endpoint: 'GET /api/v1/test-runs, GET /api/v1/test-runs/:id',
    status: 'live' as const,
    detail:
      'Active in Milestone 4. Exposes lifecycle transitions, planner output, execution steps, and errors.',
  },
  {
    capability: 'Playwright Execution, Discovery & Safe Interactive Testing',
    endpoint: 'services/automation-worker (Chromium)',
    status: 'live' as const,
    detail:
      'Active in Milestone 5B. Runs baseline checks, DOM discovery, deterministic bug rules, safe form validation testing, and same-origin navigation testing under SSRF & risk guards.',
  },
  {
    capability: 'Persisted Cross-Run Analytics & Bug Triage',
    endpoint: 'PostgreSQL + Redis/BullMQ (deferred)',
    status: 'planned' as const,
    detail:
      'Deferred to later milestones. Current execution results live in NestJS process memory.',
  },
];

export function ReportsView({
  runs,
  runsStatus,
  onNavigate,
}: ReportsViewProps) {
  const summary = computeLiveDashboardSummary(runs);

  return (
    <>
      <section className="panel" aria-labelledby="reports-heading">
        <div className="panel-header">
          <div className="panel-title-group">
            <div className="panel-title-row">
              <h2 id="reports-heading" className="panel-title">
                Execution & Defect Reports
              </h2>
              <span className="badge badge--passed">Worker Active</span>
            </div>
            <p className="panel-subtitle">
              Baseline Playwright Chromium execution results and per-run
              screenshots are inspectable in Test History; persistent analytics
              storage is deferred
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => onNavigate('history')}
            >
              <HistoryIcon />
              View Test History
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => onNavigate('new-test')}
            >
              <PlusPlayIcon />
              Create Test Plan
            </button>
          </div>
        </div>

        <div className="panel-body" style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="notice-box notice-box--info" role="note">
            <div className="notice-header">
              <span className="notice-title">
                <ReportsIcon />
                Milestone 5B Intelligent Interactive Testing &amp; Deterministic Inspection Active
              </span>
            </div>
            <p className="notice-detail">
              AutoQA executes planned runs asynchronously via{' '}
              <code className="mono">services/automation-worker</code> in
              headless Chromium, collecting bounded DOM element inventories,
              executing risk-classified form validation and same-origin
              navigation checks, and surfacing categorized findings in{' '}
              <strong>Test History</strong>. Long-term PostgreSQL persistence and
              multi-run analytics remain scheduled for a later milestone.
            </p>
          </div>

          <div className="table-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Capability</th>
                  <th>Backend Component</th>
                  <th>Status</th>
                  <th>Milestone 4 Behavior</th>
                </tr>
              </thead>
              <tbody>
                {REPORT_CAPABILITY_STATUS.map((item) => (
                  <tr key={item.capability}>
                    <td style={{ fontWeight: 600 }}>{item.capability}</td>
                    <td className="mono" style={{ color: 'var(--text-secondary)' }}>
                      {item.endpoint}
                    </td>
                    <td>
                      {item.status === 'live' ? (
                        <span className="badge badge--passed">Live</span>
                      ) : (
                        <span className="badge badge--queued">
                          Not Implemented
                        </span>
                      )}
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>
                      {item.detail}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="panel" aria-labelledby="planning-telemetry-heading">
        <div className="panel-header">
          <div className="panel-title-group">
            <div className="panel-title-row">
              <h2 id="planning-telemetry-heading" className="panel-title">
                Current Session Planning Summary
              </h2>
              <DataProvenanceBadge />
            </div>
            <p className="panel-subtitle">
              Real planning counts from <code className="mono">GET /api/v1/test-runs</code>{' '}
              (not browser execution pass/fail metrics)
            </p>
          </div>
        </div>

        <div className="panel-body">
          {runsStatus === 'loading' ? (
            <p className="field-hint">Loading session planning counts...</p>
          ) : runsStatus === 'error' ? (
            <p className="field-error">
              Unable to fetch planning summary from NestJS API.
            </p>
          ) : (
            <div className="kv-list">
              <div className="kv-row">
                <span className="kv-key">Total Runs in Session</span>
                <span className="kv-value mono">{summary.totalRuns}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">Passed Browser Runs (status: passed)</span>
                <span className="kv-value mono">{summary.passedRuns}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">
                  Active / Executing (status: running/queued)
                </span>
                <span className="kv-value mono">{summary.inProgressRuns}</span>
              </div>
              <div className="kv-row">
                <span className="kv-key">
                  Failed Runs (status: failed)
                </span>
                <span className="kv-value mono">{summary.failedRuns}</span>
              </div>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
